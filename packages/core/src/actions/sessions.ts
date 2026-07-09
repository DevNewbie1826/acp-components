import type { SessionConfigOption, SessionInfo } from '@agentclientprotocol/sdk';
import type { AcpClient } from '../client/AcpClient';
import { acpStore, findWorkspaceBySessionKey, deriveActiveSessionKey } from '../store/acpStore';
import { sessionStore } from '../store/sessionStore';
import { sessionKey, rawSessionId, refFromSessionKey } from '../identity';
import type { SessionKey } from '../identity';
import type { SessionListOptions, SessionMeta } from '../types';

/**
 * Cache the most recently observed `configOptions` on the owning agent so
 * UI surfaces without a sessionId yet (e.g. NewSessionView) can render
 * model/mode selectors. The owner is read directly from the composite
 * {@link SessionKey}. No-op if the agent is unknown or the payload empty.
 *
 * Exported so the provider can bridge a `config_option_update` notification to
 * the owning agent's cache in addition to the per-session config.
 */
export function cacheAgentConfigOptions(
  agentId: string,
  configOptions: SessionConfigOption[] | null | undefined,
): void {
  if (!configOptions) return;
  acpStore.getState().updateAgent(agentId, { configOptions });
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
function markSession(key: SessionKey, patch: Partial<SessionMeta>): void {
  acpStore.getState().updateSession(key, patch);
}

function completeReplayActivityIfIdle(key: SessionKey): void {
  const meta = (() => {
    const cwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
    return cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(key) : undefined;
  })();
  if (meta?.inFlightPrompt || meta?.running === true) return;
  sessionStore.getState().setIsStreaming(key, false);
  sessionStore.getState().failActiveToolCalls(
    key,
    'Tool status is unknown after session replay; the agent did not report this session as still running.',
  );
}

/**
 * Capability-safe, single-shot reconciliation used after a session operation
 * fails with a session-not-found error. Probes the agent using only methods it
 * advertises (preferring `session/resume`, then `session/load`, then
 * `session/list`) and returns whether the session is still valid, confirmed
 * gone (`expired`), or unverifiable (`unverified` — preserve the local shell).
 * Never throws and never calls an unsupported method. The raw transport id is
 * extracted from the composite key only at the transport boundary.
 */
export async function reconcileSession(
  client: AcpClient,
  key: SessionKey,
  cwd: string,
): Promise<'valid' | 'expired' | 'unverified'> {
  const sid = rawSessionId(key);
  // Track whether ANY probe explicitly reported the session as gone. A single
  // explicit session-not-found is treated as definitive (`expired`); everything
  // else that cannot confirm presence resolves to `unverified` so the local
  // shell survives a transient/ambiguous failure rather than being dropped.
  let sawNotFound = false;

  if (client.canResumeSession()) {
    try {
      await client.resumeSession(sid, cwd);
      return 'valid';
    } catch (err) {
      if (isSessionNotFoundError(err)) sawNotFound = true;
    }
  }
  if (client.canLoadSession()) {
    try {
      await client.loadSession(sid, cwd);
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
      if (res.sessions.some((s) => s.sessionId === sid)) return 'valid';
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
  key: SessionKey,
  cwd: string,
  notFoundErr: unknown,
): Promise<'valid' | 'expired' | 'unverified'> {
  markSession(key, { status: 'recovering' });
  const recovered = await reconcileSession(client, key, cwd);
  if (recovered === 'valid') return 'valid';
  if (recovered === 'expired') {
    markSession(key, { status: 'expired', disabledReason: 'Session no longer exists on the agent' });
    return 'expired';
  }
  markSession(key, {
    status: 'unverified',
    disabledReason: errorMessage(notFoundErr),
  });
  return 'unverified';
}

export async function createSession(client: AcpClient, agentId: string, cwd: string): Promise<SessionKey> {
  const res = await client.newSession(cwd);
  const key = sessionKey(agentId, res.sessionId);
  const meta: SessionMeta = { id: res.sessionId, cwd, agentId, loaded: true, status: 'loaded' };
  acpStore.getState().addSession(meta);
  sessionStore.getState().ensureSession(key);
  if (res.configOptions) {
    sessionStore.getState().setConfigOptions(key, res.configOptions);
  }
  cacheAgentConfigOptions(agentId, res.configOptions);
  return key;
}

export async function forkSession(client: AcpClient, sourceKey: SessionKey): Promise<SessionKey> {
  const cwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, sourceKey);
  if (!cwd) throw new Error('Source session not found in any workspace');

  const ws = acpStore.getState().workspaces.get(cwd);
  const sourceMeta = ws?.sessions.get(sourceKey);
  if (!sourceMeta) throw new Error('Source session not found');

  const res = await client.forkSession(rawSessionId(sourceKey), cwd);
  const key = sessionKey(sourceMeta.agentId, res.sessionId);
  const meta: SessionMeta = {
    id: res.sessionId,
    cwd,
    agentId: sourceMeta.agentId,
    loaded: true,
    status: 'loaded',
  };
  acpStore.getState().addSession(meta);
  sessionStore.getState().ensureSession(key);
  if (res.configOptions) {
    sessionStore.getState().setConfigOptions(key, res.configOptions);
  }
  return key;
}

export async function loadSession(client: AcpClient, key: SessionKey, cwd: string): Promise<void> {
  const sid = rawSessionId(key);
  markSession(key, { status: 'loading', disabledReason: undefined });

  const applySuccess = (res: { configOptions?: SessionConfigOption[] | null | undefined }): void => {
    if (res.configOptions) {
      sessionStore.getState().setConfigOptions(key, res.configOptions);
    }
    cacheAgentConfigOptions(refFromSessionKey(key).agentId, res.configOptions);
    markSession(key, { loaded: true, status: 'loaded', disabledReason: undefined });
    completeReplayActivityIfIdle(key);
  };

  const resetBeforeReplay = (): void => {
    // ACP `session/load` replays conversation history by streaming
    // `session/update` notifications while the request is in flight. Resetting
    // after the response wipes that replay (or leaves only a late tail), so the
    // store must be cleared immediately before the supported load request.
    if (typeof client.canLoadSession !== 'function' || client.canLoadSession()) {
      sessionStore.getState().resetSession(key);
    }
  };

  try {
    resetBeforeReplay();
    applySuccess(await client.loadSession(sid, cwd));
    return;
  } catch (err) {
    // Only session-not-found triggers reconciliation; other failures just mark
    // the session unavailable and surface the error.
    if (!isSessionNotFoundError(err)) {
      markSession(key, { status: 'unavailable', disabledReason: errorMessage(err) });
      throw err;
    }

    const outcome = await reconcileAndMarkSession(client, key, cwd, err);
    if (outcome === 'valid') {
      // Reconciliation confirmed the session is alive — retry the load once.
      try {
        resetBeforeReplay();
        applySuccess(await client.loadSession(sid, cwd));
        return;
      } catch (retryErr) {
        markSession(key, { status: 'expired', disabledReason: errorMessage(retryErr) });
        throw retryErr;
      }
    }
    // outcome is 'expired' or 'unverified' — state already recorded.
    throw err;
  }
}

export async function selectSession(client: AcpClient, key: SessionKey): Promise<void> {
  const acp = acpStore.getState();
  const cwd = findWorkspaceBySessionKey(acp.workspaces, key);
  if (!cwd) return;
  const ws = acp.workspaces.get(cwd);
  const meta = ws?.sessions.get(key);
  if (!meta) return;
  acpStore.getState().setActiveSession(key);
  if (meta.loaded) {
    try {
      await client.ensureConnected();
      if (client.canResumeSession()) {
        await client.resumeSession(rawSessionId(key), meta.cwd);
      }
      markSession(key, { loaded: true, status: 'loaded', disabledReason: undefined });
      completeReplayActivityIfIdle(key);
    } catch (err) {
      if (isSessionNotFoundError(err)) {
        await reconcileAndMarkSession(client, key, meta.cwd, err);
      } else {
        markSession(key, { status: 'unavailable', disabledReason: errorMessage(err) });
      }
    }
    return;
  }
  try {
    await loadSession(client, key, meta.cwd);
  } catch {
    // Loading is optional / may fail after a reconnect. loadSession() already
    // recorded the recovery/expired state on the session meta, so keep the
    // session active — the UI can render the disabled reason and offer retry.
  }
}

export async function closeSession(client: AcpClient, key: SessionKey): Promise<void> {
  await client.closeSession(rawSessionId(key));
  acpStore.getState().removeSession(key);
  sessionStore.getState().removeSession(key);
}

/**
 * Authoritative session deletion via ACP `session/delete`.
 *
 * Local store state (`acpStore` + `sessionStore`) is removed ONLY after the
 * server confirms the delete. On any failure the call rejects and NOTHING is
 * removed locally — there is deliberately no silent close, no local fallback,
 * and no "cosmetic" removal that could masquerade as a successful delete. The
 * caller (UI/provider) gates this by connection + `sessionCapabilities.delete`;
 * an unsupported/offline agent surfaces an explicit error instead of faking OK.
 *
 * Owner-scoped tombstoning and bounded post-delete verification live in the
 * provider's {@link MultiAgentProviderInstance.deleteSession}; this primitive
 * performs only the ACP delete + local removal of the composite row/transcript.
 */
export async function deleteSession(client: AcpClient, key: SessionKey): Promise<void> {
  await client.deleteSession(rawSessionId(key));
  acpStore.getState().removeSession(key);
  sessionStore.getState().removeSession(key);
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
export function discardLocalSession(key: SessionKey): void {
  acpStore.getState().removeSession(key);
  sessionStore.getState().removeSession(key);
}

export async function refreshSessions(
  client: AcpClient,
  agentId: string,
  cwd: string,
  options?: SessionListOptions,
): Promise<void> {
  const res = await client.listSessions(undefined, cwd);
  // Reconcile rather than replace: preserve local/active/persisted sessions,
  // refresh listed ones, and mark previously-known-but-missing sessions
  // expired (only once the full list is fetched). The pagination cursor is
  // respected so a partial page never downgrades known sessions. Tombstoned
  // sessions (owner-aware) are filtered by the store.
  acpStore.getState().reconcileSessions(res.sessions, agentId, cwd, res.nextCursor ?? null, options);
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
  options?: SessionListOptions,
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
    acpStore.getState().reconcileSessions(all, agentId, cwd, null, options);
    // Derive the active session from the FRESH server-listed result without
    // reading localStorage. A listed current active session is preserved across
    // reconnects; a single cold-boot session can become active; multiple
    // cold-boot candidates are left for explicit user selection so a huge
    // synthetic restore session or stale running hint cannot auto-load and make
    // the app look stuck.
    const st = acpStore.getState();
    const currentActive = st.activeSessionKey;
    const derivedActive = deriveActiveSessionKey(all, agentId, currentActive);
    if (derivedActive) {
      const derivedWs = findWorkspaceBySessionKey(st.workspaces, derivedActive);
      const currentWs =
        currentActive === null ? null : findWorkspaceBySessionKey(st.workspaces, currentActive);
      const activeLockedElsewhere = currentWs !== null && currentWs !== derivedWs;
      if (!activeLockedElsewhere) st.setActiveSession(derivedActive);
    }
  } catch {
    // Transient failure (agent/list unreachable): preserve local shells as
    // unverified so they survive the reconnect without claiming success.
    acpStore.getState().markSessionsUnverified(agentId, cwd);
  }
}

export async function loadMoreSessions(
  client: AcpClient,
  agentId: string,
  cwd: string,
  cursor: string,
  options?: SessionListOptions,
): Promise<void> {
  const res = await client.listSessions(cursor, cwd);
  acpStore.getState().appendSessions(res.sessions, agentId, cwd, res.nextCursor ?? null, options);
}

export async function setSessionConfigOption(
  client: AcpClient,
  key: SessionKey,
  configId: string,
  value: string | boolean,
): Promise<void> {
  const prev = sessionStore.getState().sessions.get(key)?.configOptions;
  try {
    const res = await client.setSessionConfigOption(rawSessionId(key), configId, value);
    sessionStore.getState().setConfigOptions(key, res.configOptions);
    cacheAgentConfigOptions(refFromSessionKey(key).agentId, res.configOptions);
  } catch {
    if (prev) {
      sessionStore.getState().setConfigOptions(key, prev);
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
