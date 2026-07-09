import { createStore } from 'zustand/vanilla';
import type { SessionMeta, AgentConnection, WorkspaceState } from '../types';
import type { SessionId, SessionInfo } from '@agentclientprotocol/sdk';

interface PendingAuth {
  agentId: string;
}

export function findWorkspaceBySession(
  workspaces: Map<string, WorkspaceState>,
  sessionId: SessionId,
): string | null {
  for (const [cwd, ws] of workspaces) {
    if (ws.sessions.has(sessionId)) return cwd;
  }
  return null;
}

function createWorkspace(cwd: string): WorkspaceState {
  return { cwd, sessions: new Map(), sessionListCursors: new Map() };
}

/**
 * Canonicalize a workspace cwd so the same logical directory always maps to a
 * single workspace key, regardless of trailing slashes, duplicated separators,
 * or `.`/`..` segments (backslashes are tolerated for Windows-style paths).
 *
 * This keeps reconnect / app-reload reconciliation consistent: a session the
 * server lists under `/acp/` (or `/a/./b`) rejoins the workspace keyed by `/acp`
 * (or `/a/b`) instead of forking a second workspace, and persisted local
 * metadata is merged rather than hidden behind a key mismatch.
 */
function normalizeCwd(cwd: string): string {
  if (!cwd) return cwd;
  const fwd = cwd.replace(/\\/g, '/');
  const leadingSlash = fwd.startsWith('/');
  const stack: string[] = [];
  for (const part of fwd.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  const joined = stack.join('/');
  return leadingSlash ? `/${joined}` : joined;
}

/**
 * Read the server-reported "running" flag from a `SessionInfo._meta`.
 *
 * GJC stamps a listed session's runtime state on the ACP-reserved `_meta`
 * under `running` (legacy/alias: `gjcRunning`). This bridges that untyped
 * metadata into the typed `SessionMeta.running` boolean WITHOUT inventing a
 * new ACP protocol field — `_meta` is the spec-blessed extensibility channel,
 * so we only read, never write, well-known keys.
 *
 * Returns `undefined` when no flag is present so a later, richer observation is
 * preserved rather than clobbered to `false`.
 */
function runningFromMeta(
  meta: { _meta?: Record<string, unknown> | null } | undefined | null,
): boolean | undefined {
  const m = meta?._meta;
  if (!m) return undefined;
  if (m.running === true || m.gjcRunning === true) return true;
  if (m.running === false || m.gjcRunning === false) return false;
  return undefined;
}

/**
 * Derive an active session id from a FRESH `session/list` result, WITHOUT
 * consulting localStorage.
 *
 * Reconnects preserve the existing in-memory active session when it still
 * exists in the server list. Cold boots with multiple server sessions do NOT
 * auto-select "latest" or "running" metadata: listed sessions can include
 * huge synthetic recovery sessions or stale running hints, and automatically
 * loading one can make GJC look broken before the user chooses a conversation.
 * A single listed session is safe to select because there is no ambiguity.
 */
export function deriveActiveSessionId(
  listed: ReadonlyArray<SessionInfo>,
  currentActiveId: SessionId | null,
): SessionId | null {
  if (listed.length === 0) return null;

  // 1. Existing in-memory active, if still present in the fresh list.
  if (currentActiveId !== null) {
    for (const s of listed) {
      if (s.sessionId === currentActiveId) return currentActiveId;
    }
  }

  // 2. Cold boot with exactly one server-listed session: no ambiguous choice.
  if (listed.length === 1) return listed[0].sessionId;

  // 3. Multiple cold-boot candidates: show the authoritative session list, but
  // do not auto-load a possibly huge/stale session just because it is newest or
  // carries a server running hint.
  return null;
}

interface AcpStoreState {
  agents: Map<string, AgentConnection>;
  workspaces: Map<string, WorkspaceState>;
  activeSessionId: SessionId | null;
  pendingAuth: PendingAuth | null;

  addWorkspace: (cwd: string) => void;
  removeWorkspace: (cwd: string) => void;

  addAgent: (agent: AgentConnection) => void;
  removeAgent: (id: string) => void;
  updateAgent: (id: string, update: Partial<AgentConnection>) => void;

  setSessions: (sessions: SessionInfo[], agentId: string, cwd: string) => void;
  appendSessions: (sessions: SessionInfo[], agentId: string, cwd: string, nextCursor: string | null) => void;
  /**
   * Reconcile a session list against locally-known sessions WITHOUT deleting
   * local/active/persisted metadata. Listed sessions are refreshed (server
   * metadata updated, local-only fields preserved) and marked `unverified`
   * (known to exist, not loaded locally). A previously-known session for this
   * agent that is missing from a *complete* list (no `nextCursor`) is
   * definitively absent and marked `expired` — its local metadata is retained
   * for recovery rather than removed. Pagination cursors are respected: a
   * missing session is only downgraded once the full list has been fetched.
   */
  reconcileSessions: (sessions: SessionInfo[], agentId: string, cwd: string, nextCursor: string | null) => void;
  /**
   * Mark every non-loaded session for `agentId` in workspace `cwd` as
   * `unverified`, preserving local/persisted shells across a transient failure
   * (agent unreachable, `session/list` rejected). Loaded/active sessions are
   * left untouched so a user's current session is never downgraded by a flaky
   * reconnect. Never fakes success: state honestly reflects "could not verify".
   */
  markSessionsUnverified: (agentId: string, cwd: string) => void;
  addSession: (session: SessionMeta) => void;
  removeSession: (id: SessionId) => void;
  updateSession: (id: SessionId, update: Partial<SessionMeta>) => void;
  setActiveSession: (id: SessionId | null) => void;


  setAuthRequired: (agentId: string) => void;
  clearAuthRequired: () => void;
}

export const acpStore = createStore<AcpStoreState>((set) => ({
  agents: new Map(),
  workspaces: new Map(),
  activeSessionId: null,
  pendingAuth: null,

  // --- Workspace management ---

  addWorkspace: (cwd) =>
    set((state) => {
      const norm = normalizeCwd(cwd);
      if (state.workspaces.has(norm)) return state;
      const next = new Map(state.workspaces);
      next.set(norm, createWorkspace(norm));
      return { workspaces: next };
    }),

  removeWorkspace: (cwd) =>
    set((state) => {
      const norm = normalizeCwd(cwd);
      const ws = state.workspaces.get(norm);
      if (!ws) return state;

      // If the global active session belongs to this workspace, clear it
      let activeSessionId = state.activeSessionId;
      if (activeSessionId && ws.sessions.has(activeSessionId)) {
        activeSessionId = null;
      }

      const next = new Map(state.workspaces);
      next.delete(norm);

      if (activeSessionId !== state.activeSessionId) {
        return { workspaces: next, activeSessionId: null };
      }
      return { workspaces: next };
    }),

  // --- Agent management ---

  addAgent: (agent) =>
    set((state) => {
      const next = new Map(state.agents);
      next.set(agent.id, agent);
      return { agents: next };
    }),

  removeAgent: (id) =>
    set((state) => {
      const next = new Map(state.agents);
      next.delete(id);

      const nextWorkspaces = new Map(state.workspaces);
      for (const [cwd, ws] of state.workspaces) {
        const nextSessions = new Map(ws.sessions);
        let changed = false;
        for (const [sid, meta] of ws.sessions) {
          if (meta.agentId === id) {
            nextSessions.delete(sid);
            changed = true;
          }
        }
        if (changed) {
          nextWorkspaces.set(cwd, { ...ws, sessions: nextSessions });
        }
      }

      // If the global active session was removed, clear it
      let activeSessionId = state.activeSessionId;
      if (activeSessionId) {
        let found = false;
        for (const [, ws] of nextWorkspaces) {
          if (ws.sessions.has(activeSessionId)) {
            found = true;
            break;
          }
        }
        if (!found) activeSessionId = null;
      }

      return {
        agents: next,
        workspaces: nextWorkspaces,
        ...(activeSessionId !== state.activeSessionId ? { activeSessionId: null } : {}),
      };
    }),

  updateAgent: (id, update) =>
    set((state) => {
      const existing = state.agents.get(id);
      if (!existing) return state;
      const next = new Map(state.agents);
      next.set(id, { ...existing, ...update });
      return { agents: next };
    }),

  // --- Session management ---

  setSessions: (sessions, agentId, cwd) =>
    set((state) => {
      const norm = normalizeCwd(cwd);
      const next = new Map(state.workspaces);
      const ws = next.get(norm);
      if (!ws) return state;
      const nextSessions = new Map(ws.sessions);
      for (const [sid, meta] of ws.sessions) {
        if (meta.agentId === agentId) nextSessions.delete(sid);
      }
      for (const s of sessions) {
        nextSessions.set(s.sessionId, {
          id: s.sessionId,
          title: s.title ?? undefined,
          cwd: normalizeCwd(s.cwd),
          updatedAt: s.updatedAt ?? undefined,
          agentId,
          loaded: false,
          running: runningFromMeta(s),
        });
      }
      const cursors = new Map(ws.sessionListCursors);
      cursors.delete(agentId);
      next.set(norm, { ...ws, sessions: nextSessions, sessionListCursors: cursors });
      return { workspaces: next };
    }),

  appendSessions: (sessions, agentId, cwd, nextCursor) =>
    set((state) => {
      const norm = normalizeCwd(cwd);
      const next = new Map(state.workspaces);
      const ws = next.get(norm);
      if (!ws) return state;
      const nextSessions = new Map(ws.sessions);
      for (const s of sessions) {
        const existing = nextSessions.get(s.sessionId);
        nextSessions.set(s.sessionId, {
          id: s.sessionId,
          title: s.title ?? existing?.title ?? undefined,
          cwd: normalizeCwd(s.cwd),
          updatedAt: s.updatedAt ?? existing?.updatedAt ?? undefined,
          agentId: existing?.agentId ?? agentId,
          loaded: existing?.loaded ?? false,
          status: existing?.loaded ? 'loaded' : (existing?.status ?? 'unverified'),
          disabledReason: existing?.disabledReason,
          pendingPrompt: existing?.pendingPrompt,
          hasPendingPermission: existing?.hasPendingPermission,
          running: runningFromMeta(s) ?? existing?.running,
          inFlightPrompt: existing?.inFlightPrompt,
        });
      }
      const cursors = new Map(ws.sessionListCursors);
      if (nextCursor) {
        cursors.set(agentId, nextCursor);
      } else {
        cursors.delete(agentId);
      }
      next.set(norm, { ...ws, sessions: nextSessions, sessionListCursors: cursors });
      return { workspaces: next };
    }),
  reconcileSessions: (sessions, agentId, cwd, nextCursor) =>
    set((state) => {
      const norm = normalizeCwd(cwd);
      const next = new Map(state.workspaces);
      const ws = next.get(norm);
      if (!ws) return state;
      const nextSessions = new Map(ws.sessions);
      const listedIds = new Set<string>();

      // Refresh/add listed sessions while preserving local-only fields
      // (agentId, loaded, pendingPrompt) we already knew about.
      for (const s of sessions) {
        listedIds.add(s.sessionId);
        const existing = nextSessions.get(s.sessionId);
        nextSessions.set(s.sessionId, {
          id: s.sessionId,
          title: s.title ?? existing?.title ?? undefined,
          cwd: normalizeCwd(s.cwd),
          updatedAt: s.updatedAt ?? existing?.updatedAt ?? undefined,
          agentId: existing?.agentId ?? agentId,
          loaded: existing?.loaded ?? false,
          // A session present in the list is confirmed to exist on the agent:
          // clear stale expired/unavailable/unverified markers. Preserve
          // active loaded/loading/recovering states; everything else resolves
          // to `unverified` (known to exist, not loaded locally).
          status:
            existing?.status === 'loaded'
              ? 'loaded'
              : existing?.status === 'loading'
                ? 'loading'
                : existing?.status === 'recovering'
                  ? 'recovering'
                  : 'unverified',
          disabledReason: undefined,
          pendingPrompt: existing?.pendingPrompt,
          hasPendingPermission: existing?.hasPendingPermission,
          running: runningFromMeta(s) ?? existing?.running,
          inFlightPrompt: existing?.inFlightPrompt,
        });
      }

      // A previously-known session for this agent that is missing from a
      // COMPLETE list (no nextCursor) is definitively absent on the agent.
      // Mark it `expired` — local/persisted metadata is RETAINED for recovery
      // rather than deleted, so the UI can offer to fork/recreate. Actively
      // loaded sessions are left untouched: list filtering may legitimately omit
      // an active local session, and we never blindly drop a session the user is
      // currently working in. A paginated (incomplete) list downgrades nothing.
      if (!nextCursor) {
        for (const [sid, meta] of ws.sessions) {
          if (meta.agentId !== agentId) continue;
          if (listedIds.has(sid)) continue;
          const cur = nextSessions.get(sid);
          if (!cur) continue;
          if (cur.loaded) continue;
          nextSessions.set(sid, {
            ...cur,
            status: 'expired',
            disabledReason: cur.disabledReason ?? 'Session no longer exists on the agent',
          });
        }
      }

      const cursors = new Map(ws.sessionListCursors);
      if (nextCursor) {
        cursors.set(agentId, nextCursor);
      } else {
        cursors.delete(agentId);
      }
      next.set(norm, { ...ws, sessions: nextSessions, sessionListCursors: cursors });
      return { workspaces: next };
    }),

  markSessionsUnverified: (agentId, cwd) =>
    set((state) => {
      const norm = normalizeCwd(cwd);
      const ws = state.workspaces.get(norm);
      if (!ws) return state;
      let changed = false;
      const nextSessions = new Map(ws.sessions);
      for (const [sid, meta] of ws.sessions) {
        if (meta.agentId !== agentId) continue;
        // Never downgrade a session the user is actively working in.
        if (meta.loaded) continue;
        changed = true;
        nextSessions.set(sid, {
          ...meta,
          status: 'unverified',
          disabledReason: meta.disabledReason ?? 'Session could not be verified against the agent',
        });
      }
      if (!changed) return state;
      const next = new Map(state.workspaces);
      next.set(norm, { ...ws, sessions: nextSessions });
      return { workspaces: next };
    }),

  addSession: (session) =>
    set((state) => {
      const norm = normalizeCwd(session.cwd);
      const next = new Map(state.workspaces);
      const ws = next.get(norm);
      if (!ws) return state;
      const nextSessions = new Map(ws.sessions);
      nextSessions.set(session.id, { ...session, cwd: norm });
      next.set(norm, { ...ws, sessions: nextSessions });
      return { workspaces: next };
    }),

  removeSession: (id) =>
    set((state) => {
      const cwd = findWorkspaceBySession(state.workspaces, id);
      if (!cwd) return state;
      const next = new Map(state.workspaces);
      const ws = next.get(cwd)!;
      const nextSessions = new Map(ws.sessions);
      nextSessions.delete(id);
      next.set(cwd, { ...ws, sessions: nextSessions });

      if (state.activeSessionId === id) {
        return { workspaces: next, activeSessionId: null };
      }
      return { workspaces: next };
    }),

  updateSession: (id, update) =>
    set((state) => {
      const cwd = findWorkspaceBySession(state.workspaces, id);
      if (!cwd) return state;
      const next = new Map(state.workspaces);
      const ws = next.get(cwd)!;
      const existing = ws.sessions.get(id);
      if (!existing) return state;
      const nextSessions = new Map(ws.sessions);
      nextSessions.set(id, { ...existing, ...update });
      next.set(cwd, { ...ws, sessions: nextSessions });
      return { workspaces: next };
    }),

  setActiveSession: (id) =>
    set((state) => {
      if (state.activeSessionId === id) return state;

      if (id === null) {
        return { activeSessionId: null };
      }

      // Validate session exists in some workspace
      const cwd = findWorkspaceBySession(state.workspaces, id);
      if (!cwd) return state;

      return { activeSessionId: id };
    }),

  setAuthRequired: (agentId) => set({ pendingAuth: { agentId } }),
  clearAuthRequired: () => set({ pendingAuth: null }),
}));
