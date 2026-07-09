import type { SessionId, ContentBlock, PromptResponse } from '@agentclientprotocol/sdk';
import type { AcpClient } from '../client/AcpClient';
import { sessionStore } from '../store/sessionStore';
import { acpStore, findWorkspaceBySession } from '../store/acpStore';
import { isSessionNotFoundError, reconcileAndMarkSession } from './sessions';
import type { Message } from '../types';
import { generateId } from '../utils/id';

export async function sendPrompt(client: AcpClient, sessionId: SessionId, contentBlocks: ContentBlock[]): Promise<PromptResponse> {
  const store = sessionStore.getState();
  store.ensureSession(sessionId);

  // --- Prompt delivery boundary ---
  // Validate expired/unavailable BEFORE inserting the optimistic user message.
  // A session that cannot accept delivery preserves the full payload in
  // `pendingPrompt` (for retry) and never inserts a doomed user message.
  const preCwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
  const preMeta = preCwd ? acpStore.getState().workspaces.get(preCwd)?.sessions.get(sessionId) : undefined;
  if (preMeta && (preMeta.status === 'expired' || preMeta.status === 'unavailable')) {
    acpStore.getState().updateSession(sessionId, { pendingPrompt: contentBlocks });
    throw new Error(preMeta.disabledReason ?? 'Session is not available');
  }

  const userMsg: Message = {
    id: generateId('user'),
    role: 'user',
    parts: [{ type: 'content', content: contentBlocks }],
    timestamp: Date.now(),
  };
  store.addMessage(sessionId, userMsg);

  store.setIsStreaming(sessionId, true);
  acpStore.getState().updateSession(sessionId, { inFlightPrompt: contentBlocks, pendingPrompt: undefined });

  try {
    const res = await client.prompt(sessionId, contentBlocks);
    if (res.stopReason && res.stopReason !== 'end_turn') {
      store.setStopReason(sessionId, res.stopReason);
    }
    // Prompt success is a NORMAL terminal: finalize any still-active tool calls.
    store.completeActiveToolCalls(sessionId);
    // The prompt completed: drop any stashed/reload recovery payload.
    acpStore.getState().updateSession(sessionId, { pendingPrompt: undefined, inFlightPrompt: undefined });
    return res;
  } catch (err) {
    if (isSessionNotFoundError(err)) {
      // Undelivered: the session was gone BEFORE acceptance. Preserve the full
      // payload for retry and clear the in-flight marker.
      acpStore.getState().updateSession(sessionId, { pendingPrompt: contentBlocks, inFlightPrompt: undefined });
      const cwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
      if (cwd) {
        const outcome = await reconcileAndMarkSession(client, sessionId, cwd, err);
        if (outcome === 'valid') {
          try {
            const retryRes = await client.prompt(sessionId, contentBlocks);
            store.updateMessage(sessionId, userMsg.id, { delivery: undefined });
            // Recovery succeeded: clear the stashed payload and restore the
            // session to an active (loaded) state — no lingering 'recovering'.
            acpStore.getState().updateSession(sessionId, {
              pendingPrompt: undefined,
              inFlightPrompt: undefined,
              status: 'loaded',
              disabledReason: undefined,
            });
            if (retryRes.stopReason && retryRes.stopReason !== 'end_turn') {
              store.setStopReason(sessionId, retryRes.stopReason);
            }
            store.completeActiveToolCalls(sessionId);
            return retryRes;
          } catch (retryErr) {
            // Retry failed to reach a valid session: still undelivered.
            store.failActiveToolCalls(sessionId);
            store.updateMessage(sessionId, userMsg.id, { delivery: 'failed' });
            throw retryErr;
          }
        }
      }
      // Reconcile confirmed gone / unverified: the prompt never reached a valid
      // session — classify as undelivered and keep pendingPrompt for retry.
      store.failActiveToolCalls(sessionId);
      store.updateMessage(sessionId, userMsg.id, { delivery: 'failed' });
      throw err;
    }

    // Delivered then later failed (NOT undelivered): the user message already
    // reached a valid session, so do NOT reclassify it as undelivered and do
    // NOT stash pendingPrompt. Fail still-active tools and clear in-flight.
    store.failActiveToolCalls(sessionId);
    acpStore.getState().updateSession(sessionId, { inFlightPrompt: undefined });
    throw err;
  } finally {
    store.setIsStreaming(sessionId, false);
  }
}
export async function steerPrompt(client: AcpClient, sessionId: SessionId, contentBlocks: ContentBlock[]): Promise<PromptResponse> {
  const store = sessionStore.getState();
  store.ensureSession(sessionId);

  // Delivery boundary: validate BEFORE inserting the optimistic user message.
  const preCwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
  const preMeta = preCwd ? acpStore.getState().workspaces.get(preCwd)?.sessions.get(sessionId) : undefined;
  if (preMeta && (preMeta.status === 'expired' || preMeta.status === 'unavailable')) {
    throw new Error(preMeta.disabledReason ?? 'Session is not available');
  }

  const userMsg: Message = {
    id: generateId('user'),
    role: 'user',
    parts: [{ type: 'content', content: contentBlocks }],
    timestamp: Date.now(),
  };
  store.addMessage(sessionId, userMsg);

  try {
    return await client.prompt(sessionId, contentBlocks);
  } catch (err) {
    // The steer input was accepted (user message inserted) before the failure;
    // do not reclassify a delivered-then-failed steer as undelivered. The main
    // turn's terminal cleanup owns active-tool state.
    throw err;
  }
}

export async function cancelPrompt(client: AcpClient, sessionId: SessionId): Promise<void> {
  const store = sessionStore.getState();
  try {
    await client.cancel(sessionId);
  } finally {
    // Cancel is a terminal: the turn is aborted, so still-active tools cannot
    // reach a normal completion and are marked failed. Clear streaming/in-flight
    // so the session does not appear busy after the user cancelled.
    store.failActiveToolCalls(sessionId);
    store.setIsStreaming(sessionId, false);
    acpStore.getState().updateSession(sessionId, { inFlightPrompt: undefined });
  }
}
