import type { SessionId, SessionConfigOption, SessionInfo } from '@agentclientprotocol/sdk';
import type { AcpClient } from '../client/AcpClient';
import { acpStore, findWorkspaceBySession, deriveActiveSessionId } from '../store/acpStore';
import { sessionStore } from '../store/sessionStore';
import type { SessionMeta } from '../types';

/**
 * Cache the most recently observed `configOptions` on the owning agent so
 * UI surfaces without a sessionId yet (e.g. NewSessionView) can render
 * model/mode selectors. No-op if the agent is unknown or the payload empty.
 */
function cacheAgentConfigOptions(agentId: string, configOptions: SessionConfigOption[] | null | undefined): void {
  if (!configOptions) return;
  acpStore.getState().updateAgent(agentId, { configOptions });
}

/** Look up the agentId owning a given session (across all workspaces). */
function agentIdForSession(sessionId: SessionId): string | undefined {
  const { workspaces } = acpStore.getState();
  const cwd = findWorkspaceBySession(workspaces, sessionId);
  if (!cwd) return undefined;
  return workspaces.get(cwd)?.sessions.get(sessionId)?.agentId;
}

/** Coerce an unknown thrown value into a readable string for `disabledReason`. */
function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || 'Unknown error';
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return 'Unknown error';
  }
}

/**
 * Heuristic: did a session operation fail because the session does not exist
 * on the agent (typical after a WS/backend reconnect spawned a fresh process)?
 * Matches backend "session ... not found / not available / unknown / expired"
 * messages. Deliberately does NOT treat method-not-supported failures as
 * session-not-found.
 */
export function isSessionNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const lower = (err.message ?? '').toLowerCase();
  if (!lower) return false;
  if (lower.includes('session not found')) return true;
  return (
    lower.includes('session') &&
    (lower.includes('not found') ||
      lower.includes('not available') ||
      lower.includes('unknown') ||
      lower.includes('expired') ||
      lower.includes('gone') ||
      lower.includes('missing') ||
      lower.includes('does not exist'))
  );
}

/** Patch a session's recovery metadata. Safe no-op if the session is unknown. */
function markSession(sessionId: SessionId, patch: Partial<SessionMeta>): void {
  acpStore.getState().updateSession(sessionId, patch);
}
function completeReplayActivityIfIdle(sessionId: SessionId): void {
  const cwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
  const meta = cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(sessionId) : undefined;
  if (meta?.inFlightPrompt || meta?.running === true) return;
  sessionStore.getState().setIsStreaming(sessionId, false);
  sessionStore.getState().failActiveToolCalls(
    sessionId,
    'Tool status is unknown after session replay; the agent did not report this session as still running.',
  );
}

/**
 * Capability-safe, single-shot reconciliation used after a session operation
 * fails with a session-not-found error. Probes the agent using only methods it
 * advertises (preferring `session/resume`, then `session/load`, then
 * `session/list`) and returns whether the session is still valid, confirmed
 * gone (`expired`), or unverifiable (`unverified` — preserve the local shell).
 * Never throws and never calls an unsupported method.
 */
export async function reconcileSession(
  client: AcpClient,
  sessionId: SessionId,
  cwd: string,
): Promise<'valid' | 'expired' | 'unverified'> {
  // Track whether ANY probe explicitly reported the session as gone. A single
  // explicit session-not-found is treated as definitive (`expired`); everything
  // else that cannot confirm presence resolves to `unverified` so the local
  // shell survives a transient/ambiguous failure rather than being dropped.
  let sawNotFound = false;

  if (client.canResumeSession()) {
    try {
      await client.resumeSession(sessionId, cwd);
      return 'valid';
    } catch (err) {
      if (isSessionNotFoundError(err)) sawNotFound = true;
    }
  }
  if (client.canLoadSession()) {
    try {
      await client.loadSession(sessionId, cwd);
      return 'valid';
    } catch (err) {
      if (isSessionNotFoundError(err)) sawNotFound = true;
    }
  }
  if (client.canListSessions()) {
    // A complete list can distinguish "still alive" from "definitely gone".
    // A paginated page without the session is inconclusive → fall through.
    try {
      const res = await client.listSessions(undefined, cwd);
      if (res.sessions.some((s) => s.sessionId === sessionId)) return 'valid';
      if (!res.nextCursor) return 'expired';
    } catch {
      // List itself failed (likely transient/unreachable) — fall through.
    }
  }
  return sawNotFound ? 'expired' : 'unverified';
}

/**
 * Mark a session `recovering`, run a capability-safe reconciliation, then set
 * the final recovery state. Returns `'valid'` if the session is still alive on
 * the agent (caller may retry the original operation), `'expired'` if it is
 * confirmed gone, or `'unverified'` if it could not be confirmed either way
 * (the local shell is preserved across the transient/ambiguous failure).
 * Shared by load/select/prompt recovery paths.
 */
export async function reconcileAndMarkSession(
  client: AcpClient,
  sessionId: SessionId,
  cwd: string,
  notFoundErr: unknown,
): Promise<'valid' | 'expired' | 'unverified'> {
  markSession(sessionId, { status: 'recovering' });
  const recovered = await reconcileSession(client, sessionId, cwd);
  if (recovered === 'valid') return 'valid';
  if (recovered === 'expired') {
    markSession(sessionId, { status: 'expired', disabledReason: 'Session no longer exists on the agent' });
    return 'expired';
  }
  markSession(sessionId, {
    status: 'unverified',
    disabledReason: errorMessage(notFoundErr),
  });
  return 'unverified';
}

export async function createSession(client: AcpClient, agentId: string, cwd: string): Promise<SessionId> {
  const res = await client.newSession(cwd);
  const meta: SessionMeta = { id: res.sessionId, cwd, agentId, loaded: true, status: 'loaded' };
  acpStore.getState().addSession(meta);
  sessionStore.getState().ensureSession(res.sessionId);
  if (res.configOptions) {
    sessionStore.getState().setConfigOptions(res.sessionId, res.configOptions);
  }
  cacheAgentConfigOptions(agentId, res.configOptions);
  return res.sessionId;
}

export async function forkSession(client: AcpClient, sourceSessionId: SessionId): Promise<SessionId> {
  const cwd = findWorkspaceBySession(acpStore.getState().workspaces, sourceSessionId);
  if (!cwd) throw new Error(`Source session ${sourceSessionId} not found in any workspace`);

  const ws = acpStore.getState().workspaces.get(cwd);
  const sourceMeta = ws?.sessions.get(sourceSessionId);
  if (!sourceMeta) throw new Error(`Source session ${sourceSessionId} not found`);

  const res = await client.forkSession(sourceSessionId, cwd);
  const meta: SessionMeta = { id: res.sessionId, cwd, agentId: sourceMeta.agentId, loaded: true, status: 'loaded' };
  acpStore.getState().addSession(meta);
  sessionStore.getState().ensureSession(res.sessionId);
  if (res.configOptions) {
    sessionStore.getState().setConfigOptions(res.sessionId, res.configOptions);
  }
  return res.sessionId;
}

export async function loadSession(client: AcpClient, sessionId: SessionId, cwd: string): Promise<void> {
  markSession(sessionId, { status: 'loading', disabledReason: undefined });

  const applySuccess = (res: { configOptions?: SessionConfigOption[] | null | undefined }): void => {
    if (res.configOptions) {
      sessionStore.getState().setConfigOptions(sessionId, res.configOptions);
    }
    const agentId = agentIdForSession(sessionId);
    if (agentId) cacheAgentConfigOptions(agentId, res.configOptions);
    markSession(sessionId, { loaded: true, status: 'loaded', disabledReason: undefined });
    completeReplayActivityIfIdle(sessionId);
  };

  const resetBeforeReplay = (): void => {
    // ACP `session/load` replays conversation history by streaming
    // `session/update` notifications while the request is in flight. Resetting
    // after the response wipes that replay (or leaves only a late tail), so the
    // store must be cleared immediately before the supported load request.
    if (typeof client.canLoadSession !== 'function' || client.canLoadSession()) {
      sessionStore.getState().resetSession(sessionId);
    }
  };

  try {
    resetBeforeReplay();
    applySuccess(await client.loadSession(sessionId, cwd));
    return;
  } catch (err) {
    // Only session-not-found triggers reconciliation; other failures just mark
    // the session unavailable and surface the error.
    if (!isSessionNotFoundError(err)) {
      markSession(sessionId, { status: 'unavailable', disabledReason: errorMessage(err) });
      throw err;
    }

    const outcome = await reconcileAndMarkSession(client, sessionId, cwd, err);
    if (outcome === 'valid') {
      // Reconciliation confirmed the session is alive — retry the load once.
      try {
        resetBeforeReplay();
        applySuccess(await client.loadSession(sessionId, cwd));
        return;
      } catch (retryErr) {
        markSession(sessionId, { status: 'expired', disabledReason: errorMessage(retryErr) });
        throw retryErr;
      }
    }
    // outcome is 'expired' or 'unverified' — state already recorded.
    throw err;
  }
}

export async function selectSession(client: AcpClient, sessionId: SessionId): Promise<void> {
  const acp = acpStore.getState();
  const cwd = findWorkspaceBySession(acp.workspaces, sessionId);
  if (!cwd) return;
  const ws = acp.workspaces.get(cwd);
  const meta = ws?.sessions.get(sessionId);
  if (!meta) return;
  acpStore.getState().setActiveSession(sessionId);
  if (meta.loaded) {
    try {
      await client.ensureConnected();
      if (client.canResumeSession()) {
        await client.resumeSession(sessionId, meta.cwd);
      }
      markSession(sessionId, { loaded: true, status: 'loaded', disabledReason: undefined });
      completeReplayActivityIfIdle(sessionId);
    } catch (err) {
      if (isSessionNotFoundError(err)) {
        await reconcileAndMarkSession(client, sessionId, meta.cwd, err);
      } else {
        markSession(sessionId, { status: 'unavailable', disabledReason: errorMessage(err) });
      }
    }
    return;
  }
  try {
    await loadSession(client, sessionId, meta.cwd);
  } catch {
    // Loading is optional / may fail after a reconnect. loadSession() already
    // recorded the recovery/expired state on the session meta, so keep the
    // session active — the UI can render the disabled reason and offer retry.
  }
}

export async function closeSession(client: AcpClient, sessionId: SessionId): Promise<void> {
  await client.closeSession(sessionId);
  acpStore.getState().removeSession(sessionId);
  sessionStore.getState().removeSession(sessionId);
}

/**
 * Authoritative session deletion via ACP `session/delete`.
 *
 * Local store state (`acpStore` + `sessionStore`) is removed ONLY after the
 * server confirms the delete. On any failure the call rejects and NOTHING is
 * removed locally — there is deliberately no silent close, no local fallback,
 * and no "cosmetic" removal that could masquerade as a successful delete. The
 * caller (UI) gates this by connection + `sessionCapabilities.delete`; an
 * unsupported/offline agent surfaces an explicit error instead of faking OK.
 */
export async function deleteSession(client: AcpClient, sessionId: SessionId): Promise<void> {
  await client.deleteSession(sessionId);
  acpStore.getState().removeSession(sessionId);
  sessionStore.getState().removeSession(sessionId);
}

/**
 * Discard a stale LOCAL shell WITHOUT calling ACP `session/delete`.
 *
 * This is the explicit cleanup path for sessions that can no longer be
 * authoritatively deleted on the agent — status `expired` (confirmed gone),
 * `unavailable` (reachable but broken), or `unverified` (could not be
 * verified). It removes the local `acpStore`/`sessionStore` entry only and is
 * labelled distinctly from Delete in the UI ("Discard local shell"), so it can
 * never be mistaken for an authoritative server delete and never deletes state
 * for a live, deletable session. For an authoritative removal use
 * {@link deleteSession}; never wire this into a control that reads as "Delete".
 */
export function discardLocalSession(sessionId: SessionId): void {
  acpStore.getState().removeSession(sessionId);
  sessionStore.getState().removeSession(sessionId);
}

export async function refreshSessions(client: AcpClient, agentId: string, cwd: string): Promise<void> {
  const res = await client.listSessions(undefined, cwd);
  // Reconcile rather than replace: preserve local/active/persisted sessions,
  // refresh listed ones, and mark previously-known-but-missing sessions
  // expired (only once the full list is fetched). The pagination cursor is
  // respected so a partial page never downgrades known sessions.
  acpStore.getState().reconcileSessions(res.sessions, agentId, cwd, res.nextCursor ?? null);
}

/**
 * Reconcile a workspace's sessions on agent (re)connect / app reload.
 *
 * Fetches the FULL session list (following every pagination cursor) so a local
 * session absent from a complete list is honestly marked `expired`, while a
 * session present is refreshed and marked `unverified` (exists, not loaded
 * locally). Local/persisted metadata is always merged, never hidden or deleted.
 *
 * If the agent advertises no `session/list` capability, or the list call fails
 * (agent unreachable / transient), local shells are preserved as `unverified`
 * rather than dropped or falsely marked gone — supporting server-restart and
 * app-reload continuity without faking success. Never throws.
 */
export async function reconcileWorkspaceOnConnect(
  client: AcpClient,
  agentId: string,
  cwd: string,
): Promise<void> {
  if (!client.canListSessions()) {
    acpStore.getState().markSessionsUnverified(agentId, cwd);
    return;
  }
  try {
    const all: SessionInfo[] = [];
    let cursor: string | undefined;
    do {
      const res = await client.listSessions(cursor, cwd);
      all.push(...res.sessions);
      cursor = res.nextCursor ?? undefined;
    } while (cursor);
    acpStore.getState().reconcileSessions(all, agentId, cwd, null);
    // Derive the active session from the FRESH server-listed result without
    // reading localStorage. A listed current active session is preserved across
    // reconnects; a single cold-boot session can become active; multiple
    // cold-boot candidates are left for explicit user selection so a huge
    // synthetic restore session or stale running hint cannot auto-load and make
    // the app look stuck.
    const st = acpStore.getState();
    const currentActive = st.activeSessionId;
    const derivedActive = deriveActiveSessionId(all, currentActive);
    if (derivedActive) {
      const derivedWs = findWorkspaceBySession(st.workspaces, derivedActive);
      const currentWs =
        currentActive === null ? null : findWorkspaceBySession(st.workspaces, currentActive);
      const activeLockedElsewhere = currentWs !== null && currentWs !== derivedWs;
      if (!activeLockedElsewhere) st.setActiveSession(derivedActive);
    }
  } catch {
    // Transient failure (agent/list unreachable): preserve local shells as
    // unverified so they survive the reconnect without claiming success.
    acpStore.getState().markSessionsUnverified(agentId, cwd);
  }
}

export async function loadMoreSessions(client: AcpClient, agentId: string, cwd: string, cursor: string): Promise<void> {
  const res = await client.listSessions(cursor, cwd);
  acpStore.getState().appendSessions(res.sessions, agentId, cwd, res.nextCursor ?? null);
}

export async function setSessionConfigOption(
  client: AcpClient,
  sessionId: SessionId,
  configId: string,
  value: string | boolean,
): Promise<void> {
  const prev = sessionStore.getState().sessions.get(sessionId)?.configOptions;
  try {
    const res = await client.setSessionConfigOption(sessionId, configId, value);
    sessionStore.getState().setConfigOptions(sessionId, res.configOptions);
    const agentId = agentIdForSession(sessionId);
    if (agentId) cacheAgentConfigOptions(agentId, res.configOptions);
  } catch {
    if (prev) {
      sessionStore.getState().setConfigOptions(sessionId, prev);
    }
  }
}

export async function authenticate(client: AcpClient, methodId: string): Promise<void> {
  await client.authenticate(methodId);
  acpStore.getState().clearAuthRequired();
}

export async function authenticateWithEnv(
  client: AcpClient,
  agentId: string,
  methodId: string,
  envVars: Record<string, string>,
): Promise<void> {
  const initRes = await client.reconnectWithEnv(envVars);
  acpStore.getState().updateAgent(agentId, {
    status: 'connected',
    agentInfo: client.agentInfo,
    capabilities: client.capabilities,
    authMethods: initRes.authMethods ?? [],
  });
  await client.authenticate(methodId);
  acpStore.getState().clearAuthRequired();
}
