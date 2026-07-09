import { useShallow } from 'zustand/react/shallow';
import { useCallback } from 'react';
import { useAcpContext } from '../context/AcpContext';
import { useAcpStore } from './useAcpStore';
import {
  createSession as coreCreateSession,
  loadSession as coreLoadSession,
  selectSession as coreSelectSession,
  closeSession as coreCloseSession,
  discardLocalSession as coreDiscardLocalSession,
  forkSession as coreForkSession,
  refreshSessions as coreRefreshSessions,
  loadMoreSessions as coreLoadMoreSessions,
  acpStore,
} from '@acp-components/core';
import { refFromSessionKey } from '@acp-components/core';
import type { SessionKey } from '@acp-components/core';
import { RequestError } from '@acp-components/core';
import type { AcpClient, SessionMeta } from '@acp-components/core';

export function useSessions() {
  const { getClient, deleteSession: deleteSessionOnProvider } = useAcpContext();
  const activeSessionKey = useAcpStore((s) => s.activeSessionKey);
  const setActiveSession = useAcpStore((s) => s.setActiveSession);

  const sessions = useAcpStore(
    useShallow((s) => {
      const all: SessionMeta[] = [];
      for (const ws of s.workspaces.values()) {
        for (const meta of ws.sessions.values()) {
          all.push(meta);
        }
      }
      return all;
    }),
  );

  // Owner-exact: the owning agent is encoded in the composite key, so the
  // client is resolved by decoding the key rather than scanning workspaces for
  // a raw session id (which was ambiguous across agents sharing a raw id).
  const getClientForSession = useCallback((key: SessionKey): AcpClient | null => {
    const { agentId } = refFromSessionKey(key);
    return getClient(agentId);
  }, [getClient]);

  const createSession = useCallback(async (agentId: string, cwd: string): Promise<SessionKey> => {
    const client = getClient(agentId);
    if (!client) throw new Error(`Agent ${agentId} not found`);
    try {
      return await coreCreateSession(client, agentId, cwd);
    } catch (err) {
      if (err instanceof RequestError && err.code === -32000) {
        acpStore.getState().setAuthRequired(agentId);
      }
      throw err;
    }
  }, [getClient]);

  const loadSession = useCallback(async (key: SessionKey, cwd: string) => {
    const client = getClientForSession(key);
    if (!client) throw new Error('No client for session');
    return coreLoadSession(client, key, cwd);
  }, [getClientForSession]);

  const selectSession = useCallback(async (key: SessionKey) => {
    const client = getClientForSession(key);
    if (!client) return;
    return coreSelectSession(client, key);
  }, [getClientForSession]);

  const closeSession = useCallback(async (key: SessionKey) => {
    const client = getClientForSession(key);
    // Reject instead of silently no-op'ing: close is an explicit protocol
    // operation the user invoked. The UI gates it by capability/availability,
    // but a stale/unavailable session must never fake success.
    if (!client) throw new Error('No client for session; agent is unavailable.');
    return coreCloseSession(client, key);
  }, [getClientForSession]);

  // Owner-routed authoritative delete: decode the owning agent + raw transport
  // id from the composite key, then hand both to the provider-owned delete
  // (no raw-id first-match scan — the owner is exact because it is encoded in
  // the key, so the same raw id under a different agent stays distinct).
  const deleteSession = useCallback(async (key: SessionKey) => {
    const { agentId, sessionId } = refFromSessionKey(key);
    return deleteSessionOnProvider(agentId, sessionId);
  }, [deleteSessionOnProvider]);
  // Local-only cleanup for stale shells (expired / unavailable / unverified).
  // Deliberately does NOT require a client and does NOT call ACP delete: it
  // removes the local shell only, labelled distinctly from Delete in the UI.
  const discardLocalSession = useCallback((key: SessionKey) => {
    coreDiscardLocalSession(key);
  }, []);

  const forkSession = useCallback(async (sourceKey: SessionKey): Promise<SessionKey> => {
    const client = getClientForSession(sourceKey);
    if (!client) throw new Error('No client for session');
    return coreForkSession(client, sourceKey);
  }, [getClientForSession]);

  const refreshSessions = useCallback(async (agentId: string, cwd: string) => {
    const client = getClient(agentId);
    if (!client) return;
    return coreRefreshSessions(client, agentId, cwd);
  }, [getClient]);

  const loadMoreSessions = useCallback(async (agentId: string, cwd: string) => {
    const client = getClient(agentId);
    if (!client) return;
    const cursor = acpStore.getState().workspaces.get(cwd)?.sessionListCursors.get(agentId);
    if (!cursor) return;
    return coreLoadMoreSessions(client, agentId, cwd, cursor);
  }, [getClient]);

  const sessionListCursors = useAcpStore(
    useShallow((s) => {
      const all: string[] = [];
      for (const ws of s.workspaces.values()) {
        for (const key of ws.sessionListCursors.keys()) {
          if (!all.includes(key)) all.push(key);
        }
      }
      return all;
    }),
  );

  return {
    sessions,
    activeSessionKey,
    sessionListCursors,
    setActiveSession,
    selectSession,
    createSession,
    loadSession,
    closeSession,
    deleteSession,
    discardLocalSession,
    forkSession,
    refreshSessions,
    loadMoreSessions,
  };
}
