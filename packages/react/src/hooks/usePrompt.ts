import { useCallback, useMemo } from 'react';
import { sendPrompt, steerPrompt, cancelPrompt } from '@acp-components/core';
import { refFromSessionKey } from '@acp-components/core';
import type { SessionKey, ContentBlock, PromptResponse, ConnectionStatus } from '@acp-components/core';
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
 * The owning agent is decoded from the composite `SessionKey` (owner + raw
 * transport id) — a bare raw id never identifies an owner, so two agents
 * sharing a raw id cannot collide here. The agent's connection status is read
 * reactively from the store (not captured once into a stale memo), so a
 * reconnect flips `isAvailable` back to true without remounting the host view.
 * `send` rejects (rather than silently resolving) when there is no usable
 * client so the caller can keep the composer payload intact for a retry — see
 * ChatComposer / ChatView.
 */
export function usePrompt(sessionKey: SessionKey | null): UsePromptResult {
  const { getClient } = useAcpContext();

  // Owner-exact: the agent owns this session because it is encoded in the key.
  const agentId = sessionKey ? refFromSessionKey(sessionKey).agentId : null;

  const agentStatus = useAcpStore<ConnectionStatus>((s) => {
    if (!agentId) return 'disconnected';
    return s.agents.get(agentId)?.status ?? 'disconnected';
  });

  const client = useMemo(() => (agentId ? getClient(agentId) : null), [agentId, getClient]);

  const isAvailable = !!client && agentStatus === 'connected';

  const send = useCallback(
    async (contentBlocks: ContentBlock[]) => {
      if (!sessionKey || !client) {
        // Reject — never fake success. ChatView lets this propagate so the
        // composer text + attachments are preserved for a retry.
        throw new Error('No active session client; reconnect or select a connected agent.');
      }
      return sendPrompt(client, sessionKey, contentBlocks);
    },
    [sessionKey, client],
  );
  const steer = useCallback(
    async (contentBlocks: ContentBlock[]) => {
      if (!sessionKey || !client) {
        throw new Error('No active session client; reconnect or select a connected agent.');
      }
      return steerPrompt(client, sessionKey, contentBlocks);
    },
    [sessionKey, client],
  );


  const cancel = useCallback(async () => {
    // Cancel is best-effort and fire-and-forget at the call site; swallow a
    // missing client instead of throwing into an unawaited handler.
    if (!sessionKey || !client) return;
    return cancelPrompt(client, sessionKey);
  }, [sessionKey, client]);

  return { send, steer, cancel, isAvailable, agentStatus };
}
