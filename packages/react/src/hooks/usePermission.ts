import { useCallback } from 'react';
import { useStore } from 'zustand/react';
import { useShallow } from 'zustand/react/shallow';
import { useSessionPendingPermissions } from './useSession';
import { respondToPermission, denyPermission, sessionStore } from '@acp-components/core';
import type { PermissionRequest, SessionId } from '@acp-components/core';

export function usePermission(sessionId: SessionId | null) {
  const pendingPermissions = useSessionPendingPermissions(sessionId);
  const fallbackPermissions = useStore(
    sessionStore,
    useShallow((s): PermissionRequest[] => {
      for (const [sid, data] of s.sessions) {
        if (sid !== sessionId && data.pendingPermissions.length > 0) {
          return data.pendingPermissions;
        }
      }
      return [];
    }),
  );

  const respond = useCallback((sid: SessionId, optionId: string) => {
    respondToPermission(sid, optionId);
  }, []);

  const deny = useCallback((sid: SessionId) => {
    denyPermission(sid);
  }, []);

  const currentRequest = pendingPermissions[0] ?? fallbackPermissions[0] ?? null;

  return {
    pendingPermissions: pendingPermissions.length > 0 ? pendingPermissions : fallbackPermissions,
    currentRequest,
    respond,
    deny,
  };
}
