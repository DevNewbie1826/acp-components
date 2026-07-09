import { useCallback } from 'react';
import { useStore } from 'zustand/react';
import { useShallow } from 'zustand/react/shallow';
import { useSessionPendingPermissions } from './useSession';
import { respondToPermission, denyPermission, sessionStore } from '@acp-components/core';
import type { PermissionRequest, SessionKey } from '@acp-components/core';

export function usePermission(sessionKey: SessionKey | null) {
  const pendingPermissions = useSessionPendingPermissions(sessionKey);
  const fallbackPermissions = useStore(
    sessionStore,
    useShallow((s): PermissionRequest[] => {
      for (const [sid, data] of s.sessions) {
        // Composite keys are owner-exact, so this only excludes the very same
        // (agent, raw id) session — a different agent's raw id never matches.
        if (sid !== sessionKey && data.pendingPermissions.length > 0) {
          return data.pendingPermissions;
        }
      }
      return [];
    }),
  );

  const respond = useCallback((key: SessionKey, optionId: string) => {
    respondToPermission(key, optionId);
  }, []);

  const deny = useCallback((key: SessionKey) => {
    denyPermission(key);
  }, []);

  const currentRequest = pendingPermissions[0] ?? fallbackPermissions[0] ?? null;

  return {
    pendingPermissions: pendingPermissions.length > 0 ? pendingPermissions : fallbackPermissions,
    currentRequest,
    respond,
    deny,
  };
}
