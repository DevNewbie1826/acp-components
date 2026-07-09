import { sessionStore } from '../store/sessionStore';
import type { SessionKey } from '../identity';

/**
 * Resolve the most recent pending permission request for a session.
 * Indexed by composite {@link SessionKey} so two agents sharing a raw
 * transport session id never resolve each other's request.
 */
export function respondToPermission(key: SessionKey, optionId: string): void {
  const reqs = sessionStore.getState().sessions.get(key)?.pendingPermissions ?? [];
  const req = reqs[0];
  if (req) {
    req.resolve(optionId);
    sessionStore.getState().removePermissionRequest(key, req.id);
  }
}

/**
 * Deny the most recent pending permission request for a session.
 * Indexed by composite {@link SessionKey}.
 */
export function denyPermission(key: SessionKey): void {
  const reqs = sessionStore.getState().sessions.get(key)?.pendingPermissions ?? [];
  const req = reqs[0];
  if (req) {
    req.reject();
    sessionStore.getState().removePermissionRequest(key, req.id);
  }
}
