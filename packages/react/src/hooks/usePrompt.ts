import { useCallback, useMemo } from 'react';
import { sendPrompt, steerPrompt, cancelPrompt } from '@acp-components/core';
import type { SessionId, ContentBlock, PromptResponse, ConnectionStatus } from '@acp-components/core';
import { useAcpContext } from '../context/AcpContext';
import { useAcpStore } from './useAcpStore';

export interface UsePromptResult {
  send: (contentBlocks: ContentBlock[]) => Promise<PromptResponse | undefined>;
  steer: (contentBlocks: ContentBlock[]) => Promise<PromptResponse | undefined>;
  /** Best-effort cancel; never throws (callers fire-and-forget via `void`). */
  cancel: () => Promise<void>;
  /** True when a usable, connected client exists for this session. */
  isAvailable: boolean;
  /** Connection status of the session's owning agent (reactive). */
  agentStatus: ConnectionStatus;
}

/**
 * Prompt send/cancel wiring for a single session.
 *
 * The owning agent + its connection status are read reactively from the store
 * (not captured once into a stale memo), so a reconnect flips `isAvailable`
 * back to true without remounting the host view. `send` rejects (rather than
 * silently resolving) when there is no usable client so the caller can keep the
 * composer payload intact for a retry — see ChatComposer / ChatView.
 */
export function usePrompt(sessionId: SessionId | null): UsePromptResult {
  const { getClient } = useAcpContext();

  const agentId = useAcpStore<string | null>((s) => {
    if (!sessionId) return null;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.agentId;
    }
    return null;
  });

  const agentStatus = useAcpStore<ConnectionStatus>((s) => {
    if (!agentId) return 'disconnected';
    return s.agents.get(agentId)?.status ?? 'disconnected';
  });

  const client = useMemo(() => (agentId ? getClient(agentId) : null), [agentId, getClient]);

  const isAvailable = !!client && agentStatus === 'connected';

  const send = useCallback(
    async (contentBlocks: ContentBlock[]) => {
      if (!sessionId || !client) {
        // Reject — never fake success. ChatView lets this propagate so the
        // composer text + attachments are preserved for a retry.
        throw new Error('No active session client; reconnect or select a connected agent.');
      }
      return sendPrompt(client, sessionId, contentBlocks);
    },
    [sessionId, client],
  );
  const steer = useCallback(
    async (contentBlocks: ContentBlock[]) => {
      if (!sessionId || !client) {
        throw new Error('No active session client; reconnect or select a connected agent.');
      }
      return steerPrompt(client, sessionId, contentBlocks);
    },
    [sessionId, client],
  );


  const cancel = useCallback(async () => {
    // Cancel is best-effort and fire-and-forget at the call site; swallow a
    // missing client instead of throwing into an unawaited handler.
    if (!sessionId || !client) return;
    return cancelPrompt(client, sessionId);
  }, [sessionId, client]);

  return { send, steer, cancel, isAvailable, agentStatus };
}
