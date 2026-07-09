import type { PlatformStorage, SessionMeta } from '@acp-components/core';



/**
 * Server-authoritative freshness boundary (no-op).
 *
 * ACP-derived state — workspaces, sessions, the active session id, and any
 * in-flight prompt markers — must be seeded fresh from the server/ACP, never
 * from browser storage. This component used to load that state from
 * `platform.storage('workspaces')` and replay it into the store on mount, then
 * persist it back on every change; that round-trip could resurrect deleted
 * workspaces/sessions and diverge from the server.
 *
 * It is now a deliberate no-op, retained only so `<PlatformProvider
 * autoWorkspaces>` (and hosts that still mount it) renders without behavior
 * change. Hosts hydrate the store themselves from the authoritative source —
 * the web demo fetches `/api/workspaces` at boot and replays the results into
 * `acpStore` (see examples/demo/src/main.tsx).
 *
 * The load/save helpers below stay exported for backward compatibility (they are
 * re-exported from the package barrel); new code must not use them to hydrate
 * ACP state.
 */
export function PlatformWorkspacesAuto() {
  return null;
}

/**
 * Legacy compatibility helper.
 *
 * Browser/platform storage is no longer an ACP workspace source of truth. This
 * returns an empty list even if old keys are still present so callers cannot
 * accidentally rehydrate stale workspaces; hosts must seed workspaces from a
 * server/authoritative source and sessions from ACP `session/list`.
 */
export async function loadWorkspaces(_storage: PlatformStorage): Promise<string[]> {
  return [];
}

/** Legacy compatibility helper: never persists ACP-derived workspace state. */
export async function saveWorkspaces(
  _storage: PlatformStorage,
  _paths: string[],
): Promise<void> {
}



export async function loadSessions(_storage: PlatformStorage): Promise<SessionMeta[]> {
  return [];
}

export async function loadActiveSessionId(_storage: PlatformStorage): Promise<string | null> {
  return null;
}



export async function saveSessions(
  _storage: PlatformStorage,
  _sessions: SessionMeta[],
  _activeSessionId: string | null = null,
): Promise<void> {
}
