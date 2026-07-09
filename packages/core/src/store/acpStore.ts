import { createStore } from 'zustand/vanilla';
import type {
  SessionMeta,
  AgentConnection,
  WorkspaceState,
  SessionStatus,
  IsTombstoned,
  SessionListOptions,
} from '../types';
import type { SessionInfo } from '@agentclientprotocol/sdk';
import { sessionKey } from '../identity';
import type { SessionKey } from '../identity';

interface PendingAuth {
  agentId: string;
}

/**
 * Owner-exact workspace lookup: find the workspace cwd that owns a given
 * composite {@link SessionKey}. Replaces the raw-`SessionId` lookup, which was
 * ambiguous across agents.
 */
export function findWorkspaceBySessionKey(
  workspaces: Map<string, WorkspaceState>,
  key: SessionKey,
): string | null {
  for (const [cwd, ws] of workspaces) {
    if (ws.sessions.has(key)) return cwd;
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
 * NOTE: this remains lexical normalization. Workspace-key authority (Go/server
 * canonical cwd) is wired separately; until then two lexically-distinct paths
 * for the same directory still key distinct workspaces.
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
 * under `running` (legacy/alias: `gjcRunning`). `_meta` is the spec-blessed
 * extensibility channel, so we only read, never write, well-known keys.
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

/** Lifecycle status to record for a listed session, preserving active states. */
function reconcileStatus(existing: SessionMeta | undefined): SessionStatus {
  if (existing?.status === 'loaded') return 'loaded';
  if (existing?.status === 'loading') return 'loading';
  if (existing?.status === 'recovering') return 'recovering';
  return 'unverified';
}

/**
 * Build/refresh a {@link SessionMeta} from a fresh `session/list` entry,
 * preserving local-only fields (agentId, loaded, prompts, permissions) from the
 * prior meta. Server-proven fields (title/cwd/updatedAt/running) win; lifecycle
 * markers that contradict "this session exists on the agent" are cleared.
 */
function refreshMetaFromListed(
  s: SessionInfo,
  agentId: string,
  prev: SessionMeta | undefined,
): SessionMeta {
  return {
    id: s.sessionId,
    title: s.title ?? prev?.title ?? undefined,
    cwd: normalizeCwd(s.cwd),
    updatedAt: s.updatedAt ?? prev?.updatedAt ?? undefined,
    agentId: prev?.agentId ?? agentId,
    loaded: prev?.loaded ?? false,
    status: reconcileStatus(prev),
    disabledReason: undefined,
    pendingPrompt: prev?.pendingPrompt,
    hasPendingPermission: prev?.hasPendingPermission,
    running: runningFromMeta(s) ?? prev?.running,
    inFlightPrompt: prev?.inFlightPrompt,
  };
}

/**
 * Build/refresh a {@link SessionMeta} from an appended (paginated) list entry.
 * Differs from a full reconcile in that it never clears an existing
 * disabled/pending state and resolves status from local facts only.
 */
function appendMetaFromListed(
  s: SessionInfo,
  agentId: string,
  prev: SessionMeta | undefined,
): SessionMeta {
  return {
    id: s.sessionId,
    title: s.title ?? prev?.title ?? undefined,
    cwd: normalizeCwd(s.cwd),
    updatedAt: s.updatedAt ?? prev?.updatedAt ?? undefined,
    agentId: prev?.agentId ?? agentId,
    loaded: prev?.loaded ?? false,
    status: prev?.loaded ? 'loaded' : (prev?.status ?? 'unverified'),
    disabledReason: prev?.disabledReason,
    pendingPrompt: prev?.pendingPrompt,
    hasPendingPermission: prev?.hasPendingPermission,
    running: runningFromMeta(s) ?? prev?.running,
    inFlightPrompt: prev?.inFlightPrompt,
  };
}

/**
 * Return a CLONED, independently-mutable workspace bucket for `cwd` within the
 * `next` workspaces map (creating it if absent), cloning its sessions map at
 * most once per action via the `dirty` set. This preserves zustand immutability
 * without re-cloning a bucket that was already dirtied earlier in the same
 * reducer.
 */
function withBucket(
  next: Map<string, WorkspaceState>,
  cwd: string,
  dirty: Set<string>,
): WorkspaceState {
  const norm = normalizeCwd(cwd);
  const existing = next.get(norm);
  if (existing) {
    if (!dirty.has(norm)) {
      next.set(norm, { ...existing, sessions: new Map(existing.sessions) });
      dirty.add(norm);
    }
    return next.get(norm)!;
  }
  const fresh = createWorkspace(norm);
  next.set(norm, fresh);
  dirty.add(norm);
  return fresh;
}

/**
 * Ensure `key` lives ONLY in the `targetCwd` bucket, returning any prior meta
 * for it (from whichever bucket held it). A stale copy in a different bucket is
 * removed so a composite {@link SessionKey} is never duplicated across
 * workspaces — this is what makes `s.cwd`-based bucketing honest even when a
 * session's reported directory changes between lists.
 */
function relocateKey(
  next: Map<string, WorkspaceState>,
  dirty: Set<string>,
  key: SessionKey,
  targetCwd: string,
): SessionMeta | undefined {
  const target = normalizeCwd(targetCwd);
  for (const [cwd, ws] of next) {
    const meta = ws.sessions.get(key);
    if (!meta) continue;
    if (cwd !== target) {
      withBucket(next, cwd, dirty).sessions.delete(key);
    }
    return meta;
  }
  return undefined;
}

/**
 * Derive the active {@link SessionKey} from a FRESH `session/list` result,
 * WITHOUT consulting localStorage.
 *
 * Reconnects preserve the existing in-memory active session when it still
 * exists in the server list. Cold boots with multiple server sessions do NOT
 * auto-select "latest" or "running" metadata: listed sessions can include huge
 * synthetic recovery sessions or stale running hints, and automatically loading
 * one can look broken before the user chooses a conversation. A single listed
 * session is safe to select because there is no ambiguity.
 */
export function deriveActiveSessionKey(
  listed: ReadonlyArray<SessionInfo>,
  agentId: string,
  currentActiveKey: SessionKey | null,
): SessionKey | null {
  if (listed.length === 0) return null;

  // 1. Existing in-memory active, if still present in the fresh list.
  if (currentActiveKey !== null) {
    for (const s of listed) {
      if (sessionKey(agentId, s.sessionId) === currentActiveKey) return currentActiveKey;
    }
  }

  // 2. Cold boot with exactly one server-listed session: no ambiguous choice.
  if (listed.length === 1) return sessionKey(agentId, listed[0].sessionId);

  // 3. Multiple cold-boot candidates: show the authoritative session list, but
  // do not auto-load a possibly huge/stale session just because it is newest or
  // carries a server running hint.
  return null;
}

interface AcpStoreState {
  agents: Map<string, AgentConnection>;
  workspaces: Map<string, WorkspaceState>;
  activeSessionKey: SessionKey | null;
  pendingAuth: PendingAuth | null;

  addWorkspace: (cwd: string) => void;
  removeWorkspace: (cwd: string) => void;

  addAgent: (agent: AgentConnection) => void;
  removeAgent: (id: string) => void;
  updateAgent: (id: string, update: Partial<AgentConnection>) => void;

  /**
   * Replace the session list for `agentId` scoped to workspace `cwd`, then
   * insert each listed session into the bucket matching its OWN normalized
   * `s.cwd` (not the requested cwd). Tombstoned sessions are filtered. Clears
   * this agent's pagination cursor for the scoped workspace.
   */
  setSessions: (sessions: SessionInfo[], agentId: string, cwd: string, options?: SessionListOptions) => void;
  /**
   * Append a (possibly paginated) page of sessions for `agentId`, bucketing
   * each by its OWN `s.cwd`. Existing local fields are preserved; the cursor
   * for this agent in the scoped workspace is advanced/cleared.
   */
  appendSessions: (sessions: SessionInfo[], agentId: string, cwd: string, nextCursor: string | null, options?: SessionListOptions) => void;
  /**
   * Reconcile a per-cwd session list WITHOUT deleting local/active/persisted
   * metadata. Listed sessions are refreshed (server metadata updated, local
   * fields preserved), bucketed by their OWN `s.cwd`, and marked `unverified`.
   * A previously-known session for this agent in the scoped workspace that is
   * missing from a *complete* list (no `nextCursor`) is marked `expired` —
   * metadata retained for recovery. Tombstoned sessions are filtered.
   */
  reconcileSessions: (sessions: SessionInfo[], agentId: string, cwd: string, nextCursor: string | null, options?: SessionListOptions) => void;
  /**
   * Global, cross-workspace reconcile. Groups list results by each session's
   * normalized `s.cwd`, creating honest workspace buckets only for
   * server-proven sessions and moving existing matching keys into the correct
   * bucket. Absent sessions are expired ONLY on a complete global list
   * (no `nextCursor`); otherwise local shells survive an incomplete/paginated
   * list. Tombstoned sessions are filtered.
   */
  reconcileSessionsGlobal: (sessions: SessionInfo[], agentId: string, nextCursor: string | null, options?: SessionListOptions) => void;
  /**
   * Mark every non-loaded session for `agentId` in workspace `cwd` as
   * `unverified`, preserving local/persisted shells across a transient failure
   * (agent unreachable, `session/list` rejected). Loaded/active sessions are
   * left untouched. Never fakes success: state honestly reflects "could not
   * verify".
   */
  markSessionsUnverified: (agentId: string, cwd: string) => void;
  addSession: (session: SessionMeta) => void;
  removeSession: (key: SessionKey) => void;
  updateSession: (key: SessionKey, update: Partial<SessionMeta>) => void;
  setActiveSession: (key: SessionKey | null) => void;


  setAuthRequired: (agentId: string) => void;
  clearAuthRequired: () => void;
}

export const acpStore = createStore<AcpStoreState>((set) => ({
  agents: new Map(),
  workspaces: new Map(),
  activeSessionKey: null,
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
      let activeSessionKey = state.activeSessionKey;
      if (activeSessionKey && ws.sessions.has(activeSessionKey)) {
        activeSessionKey = null;
      }

      const next = new Map(state.workspaces);
      next.delete(norm);

      if (activeSessionKey !== state.activeSessionKey) {
        return { workspaces: next, activeSessionKey: null };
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
      const dirty = new Set<string>();
      for (const [cwd, ws] of state.workspaces) {
        let hasAgent = false;
        for (const [, meta] of ws.sessions) {
          if (meta.agentId === id) {
            hasAgent = true;
            break;
          }
        }
        if (hasAgent) {
          const bucket = withBucket(nextWorkspaces, cwd, dirty);
          for (const [key, meta] of bucket.sessions) {
            if (meta.agentId === id) bucket.sessions.delete(key);
          }
        }
      }

      // If the global active session was removed, clear it
      let activeSessionKey = state.activeSessionKey;
      if (activeSessionKey) {
        let found = false;
        for (const [, ws] of nextWorkspaces) {
          if (ws.sessions.has(activeSessionKey)) {
            found = true;
            break;
          }
        }
        if (!found) activeSessionKey = null;
      }

      return {
        agents: next,
        workspaces: nextWorkspaces,
        ...(activeSessionKey !== state.activeSessionKey ? { activeSessionKey: null } : {}),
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

  // --- Session list management ---

  setSessions: (sessions, agentId, cwd, options) =>
    set((state) => {
      const scope = normalizeCwd(cwd);
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const isTombstoned = options?.isTombstoned;

      // Replace semantics: drop every this-agent session from the scoped bucket.
      if (next.has(scope)) {
        const scoped = withBucket(next, scope, dirty);
        for (const [key, meta] of scoped.sessions) {
          if (meta.agentId === agentId) scoped.sessions.delete(key);
        }
      }

      // Insert listed sessions into their OWN cwd buckets (honest bucketing).
      for (const s of sessions) {
        if (isTombstoned?.(agentId, s.sessionId)) continue;
        const bucketCwd = normalizeCwd(s.cwd);
        const key = sessionKey(agentId, s.sessionId);
        relocateKey(next, dirty, key, bucketCwd);
        const bucket = withBucket(next, bucketCwd, dirty);
        bucket.sessions.set(key, {
          id: s.sessionId,
          title: s.title ?? undefined,
          cwd: bucketCwd,
          updatedAt: s.updatedAt ?? undefined,
          agentId,
          loaded: false,
          running: runningFromMeta(s),
        });
      }

      // Clear this agent's pagination cursor for the scoped workspace.
      if (next.has(scope)) {
        const scoped = withBucket(next, scope, dirty);
        const cursors = new Map(scoped.sessionListCursors);
        cursors.delete(agentId);
        scoped.sessionListCursors = cursors;
      }

      return { workspaces: next };
    }),

  appendSessions: (sessions, agentId, cwd, nextCursor, options) =>
    set((state) => {
      const scope = normalizeCwd(cwd);
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const isTombstoned = options?.isTombstoned;

      for (const s of sessions) {
        if (isTombstoned?.(agentId, s.sessionId)) continue;
        const bucketCwd = normalizeCwd(s.cwd);
        const key = sessionKey(agentId, s.sessionId);
        const prev = relocateKey(next, dirty, key, bucketCwd);
        const bucket = withBucket(next, bucketCwd, dirty);
        bucket.sessions.set(key, appendMetaFromListed(s, agentId, bucket.sessions.get(key) ?? prev));
      }

      // Advance/clear this agent's pagination cursor for the scoped workspace.
      if (next.has(scope)) {
        const scoped = withBucket(next, scope, dirty);
        const cursors = new Map(scoped.sessionListCursors);
        if (nextCursor) cursors.set(agentId, nextCursor);
        else cursors.delete(agentId);
        scoped.sessionListCursors = cursors;
      }

      return { workspaces: next };
    }),

  reconcileSessions: (sessions, agentId, cwd, nextCursor, options) =>
    set((state) => {
      const scope = normalizeCwd(cwd);
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const isTombstoned = options?.isTombstoned;
      const listedKeys = new Set<SessionKey>();

      for (const s of sessions) {
        if (isTombstoned?.(agentId, s.sessionId)) continue;
        const bucketCwd = normalizeCwd(s.cwd);
        const key = sessionKey(agentId, s.sessionId);
        listedKeys.add(key);
        const prev = relocateKey(next, dirty, key, bucketCwd);
        const bucket = withBucket(next, bucketCwd, dirty);
        bucket.sessions.set(key, refreshMetaFromListed(s, agentId, bucket.sessions.get(key) ?? prev));
      }

      // Advance/clear the cursor for the scoped workspace.
      if (next.has(scope)) {
        const scoped = withBucket(next, scope, dirty);
        const cursors = new Map(scoped.sessionListCursors);
        if (nextCursor) cursors.set(agentId, nextCursor);
        else cursors.delete(agentId);
        scoped.sessionListCursors = cursors;
      }

      // A previously-known session for this agent in the SCOPED bucket that is
      // missing from a COMPLETE list is definitively absent on the agent: mark
      // it `expired`, retaining local metadata for recovery. Actively loaded
      // sessions are left untouched. A paginated list downgrades nothing.
      if (!nextCursor && next.has(scope)) {
        const scoped = next.get(scope)!;
        const bucket = withBucket(next, scope, dirty);
        for (const [key, meta] of scoped.sessions) {
          if (meta.agentId !== agentId) continue;
          if (listedKeys.has(key)) continue;
          if (meta.loaded) continue;
          bucket.sessions.set(key, {
            ...meta,
            status: 'expired',
            disabledReason: meta.disabledReason ?? 'Session no longer exists on the agent',
          });
        }
      }

      return { workspaces: next };
    }),

  reconcileSessionsGlobal: (sessions, agentId, nextCursor, options) =>
    set((state) => {
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const isTombstoned = options?.isTombstoned;
      const listedKeys = new Set<SessionKey>();

      // Snapshot existing this-agent keys and their current bucket cwd, so the
      // expiry pass can find them again and we only expire on a full list.
      const existingByKey = new Map<SessionKey, string>();
      for (const [cwd, ws] of next) {
        for (const [key, meta] of ws.sessions) {
          if (meta.agentId === agentId) existingByKey.set(key, cwd);
        }
      }

      for (const s of sessions) {
        if (isTombstoned?.(agentId, s.sessionId)) continue;
        const bucketCwd = normalizeCwd(s.cwd);
        const key = sessionKey(agentId, s.sessionId);
        listedKeys.add(key);
        const prev = relocateKey(next, dirty, key, bucketCwd);
        const bucket = withBucket(next, bucketCwd, dirty);
        bucket.sessions.set(key, refreshMetaFromListed(s, agentId, bucket.sessions.get(key) ?? prev));
      }

      // Only a COMPLETE global list authorizes expiring sessions: mark every
      // known this-agent session absent from the list as `expired` (metadata
      // retained), never touching actively loaded sessions. A paginated or
      // partial global list downgrades nothing.
      if (!nextCursor) {
        for (const [key, cwd] of existingByKey) {
          if (listedKeys.has(key)) continue;
          const bucket = withBucket(next, cwd, dirty);
          const cur = bucket.sessions.get(key);
          if (!cur || cur.loaded) continue;
          bucket.sessions.set(key, {
            ...cur,
            status: 'expired',
            disabledReason: cur.disabledReason ?? 'Session no longer exists on the agent',
          });
        }
      }

      return { workspaces: next };
    }),

  markSessionsUnverified: (agentId, cwd) =>
    set((state) => {
      const scope = normalizeCwd(cwd);
      const ws = state.workspaces.get(scope);
      if (!ws) return state;
      let changed = false;
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const bucket = withBucket(next, scope, dirty);
      for (const [key, meta] of ws.sessions) {
        if (meta.agentId !== agentId) continue;
        // Never downgrade a session the user is actively working in.
        if (meta.loaded) continue;
        changed = true;
        bucket.sessions.set(key, {
          ...meta,
          status: 'unverified',
          disabledReason: meta.disabledReason ?? 'Session could not be verified against the agent',
        });
      }
      if (!changed) return state;
      return { workspaces: next };
    }),

  addSession: (session) =>
    set((state) => {
      const bucketCwd = normalizeCwd(session.cwd);
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const key = sessionKey(session.agentId, session.id);
      relocateKey(next, dirty, key, bucketCwd);
      const bucket = withBucket(next, bucketCwd, dirty);
      bucket.sessions.set(key, { ...session, cwd: bucketCwd });
      return { workspaces: next };
    }),

  removeSession: (key) =>
    set((state) => {
      const cwd = findWorkspaceBySessionKey(state.workspaces, key);
      if (!cwd) return state;
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const bucket = withBucket(next, cwd, dirty);
      bucket.sessions.delete(key);

      if (state.activeSessionKey === key) {
        return { workspaces: next, activeSessionKey: null };
      }
      return { workspaces: next };
    }),

  updateSession: (key, update) =>
    set((state) => {
      const cwd = findWorkspaceBySessionKey(state.workspaces, key);
      if (!cwd) return state;
      const next = new Map(state.workspaces);
      const dirty = new Set<string>();
      const bucket = withBucket(next, cwd, dirty);
      const existing = bucket.sessions.get(key);
      if (!existing) return state;
      bucket.sessions.set(key, { ...existing, ...update });
      return { workspaces: next };
    }),

  setActiveSession: (key) =>
    set((state) => {
      if (state.activeSessionKey === key) return state;

      if (key === null) {
        return { activeSessionKey: null };
      }

      // Validate session exists in some workspace
      const cwd = findWorkspaceBySessionKey(state.workspaces, key);
      if (!cwd) return state;

      return { activeSessionKey: key };
    }),

  setAuthRequired: (agentId) => set({ pendingAuth: { agentId } }),
  clearAuthRequired: () => set({ pendingAuth: null }),
}));
