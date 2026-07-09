import type { ContentBlock, PromptResponse } from '@agentclientprotocol/sdk';
import type { AcpClient } from '../client/AcpClient';
import { sessionStore } from '../store/sessionStore';
import { acpStore, findWorkspaceBySessionKey } from '../store/acpStore';
import { rawSessionId } from '../identity';
import type { SessionKey } from '../identity';
import { isSessionNotFoundError, reconcileAndMarkSession } from './sessions';
import type { Message } from '../types';
import { generateId } from '../utils/id';

/**
 * Read the owning session meta for a composite key (undefined if unknown).
 * Owner-exact via the composite key — never ambiguous across agents.
 */
function sessionMetaFor(key: SessionKey) {
  const cwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
  return cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(key) : undefined;
}

/**
 * Clear streaming ONLY when the server does not report the session as running.
 * A server-reported `running=true` (bridged from `_meta.running`) is authoritative
 * for busy state across quiet turns, so a turn-completion streaming clear must
 * not beat it — the explicit terminal signal (`_meta.running=false`) owns the
 * final clear. Terminal precedence: `running=false` > prompt success/cancel >
 * recovered-silence (non-running only).
 */
function clearStreamingIfNotRunning(key: SessionKey): void {
  if (sessionMetaFor(key)?.running === true) return;
  sessionStore.getState().setIsStreaming(key, false);
}

export async function sendPrompt(
  client: AcpClient,
  key: SessionKey,
  contentBlocks: ContentBlock[],
): Promise<PromptResponse> {
  const store = sessionStore.getState();
  store.ensureSession(key);

  // --- Prompt delivery boundary ---
  // Validate expired/unavailable BEFORE inserting the optimistic user message.
  // A session that cannot accept delivery preserves the full payload in
  // `pendingPrompt` (for retry) and never inserts a doomed user message.
  const preMeta = sessionMetaFor(key);
  if (preMeta && (preMeta.status === 'expired' || preMeta.status === 'unavailable')) {
    acpStore.getState().updateSession(key, { pendingPrompt: contentBlocks });
    throw new Error(preMeta.disabledReason ?? 'Session is not available');
  }

  const userMsg: Message = {
    id: generateId('user'),
    role: 'user',
    parts: [{ type: 'content', content: contentBlocks }],
    timestamp: Date.now(),
  };
  store.addMessage(key, userMsg);

  store.setIsStreaming(key, true);
  acpStore.getState().updateSession(key, { inFlightPrompt: contentBlocks, pendingPrompt: undefined });

  try {
    // Raw session id is extracted ONLY here, at the transport boundary.
    const res = await client.prompt(rawSessionId(key), contentBlocks);
    if (res.stopReason && res.stopReason !== 'end_turn') {
      store.setStopReason(key, res.stopReason);
    }
    // Prompt success is a NORMAL terminal: finalize any still-active tool calls.
    store.completeActiveToolCalls(key);
    // The prompt completed: drop any stashed/reload recovery payload.
    acpStore.getState().updateSession(key, { pendingPrompt: undefined, inFlightPrompt: undefined });
    return res;
  } catch (err) {
    if (isSessionNotFoundError(err)) {
      // Undelivered: the session was gone BEFORE acceptance. Preserve the full
      // payload for retry and clear the in-flight marker.
      acpStore.getState().updateSession(key, { pendingPrompt: contentBlocks, inFlightPrompt: undefined });
      const cwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
      if (cwd) {
        const outcome = await reconcileAndMarkSession(client, key, cwd, err);
        if (outcome === 'valid') {
          try {
            const retryRes = await client.prompt(rawSessionId(key), contentBlocks);
            store.updateMessage(key, userMsg.id, { delivery: undefined });
            // Recovery succeeded: clear the stashed payload and restore the
            // session to an active (loaded) state — no lingering 'recovering'.
            acpStore.getState().updateSession(key, {
              pendingPrompt: undefined,
              inFlightPrompt: undefined,
              status: 'loaded',
              disabledReason: undefined,
            });
            if (retryRes.stopReason && retryRes.stopReason !== 'end_turn') {
              store.setStopReason(key, retryRes.stopReason);
            }
            store.completeActiveToolCalls(key);
            return retryRes;
          } catch (retryErr) {
            // Retry failed to reach a valid session: still undelivered.
            store.failActiveToolCalls(key);
            store.updateMessage(key, userMsg.id, { delivery: 'failed' });
            throw retryErr;
          }
        }
      }
      // Reconcile confirmed gone / unverified: the prompt never reached a valid
      // session — classify as undelivered and keep pendingPrompt for retry.
      store.failActiveToolCalls(key);
      store.updateMessage(key, userMsg.id, { delivery: 'failed' });
      throw err;
    }

    // Delivered then later failed (NOT undelivered): the user message already
    // reached a valid session, so do NOT reclassify it as undelivered and do
    // NOT stash pendingPrompt. Fail still-active tools and clear in-flight.
    store.failActiveToolCalls(key);
    acpStore.getState().updateSession(key, { inFlightPrompt: undefined });
    throw err;
  } finally {
    // Respect a server-reported running turn: the explicit `_meta.running=false`
    // terminal (not this completion) owns the final busy clear.
    clearStreamingIfNotRunning(key);
  }
}

export async function steerPrompt(
  client: AcpClient,
  key: SessionKey,
  contentBlocks: ContentBlock[],
): Promise<PromptResponse> {
  const store = sessionStore.getState();
  store.ensureSession(key);

  // Delivery boundary: validate BEFORE inserting the optimistic user message.
  const preMeta = sessionMetaFor(key);
  if (preMeta && (preMeta.status === 'expired' || preMeta.status === 'unavailable')) {
    throw new Error(preMeta.disabledReason ?? 'Session is not available');
  }

  const userMsg: Message = {
    id: generateId('user'),
    role: 'user',
    parts: [{ type: 'content', content: contentBlocks }],
    timestamp: Date.now(),
  };
  store.addMessage(key, userMsg);

  try {
    // Raw session id extracted only at the transport boundary.
    return await client.prompt(rawSessionId(key), contentBlocks);
  } catch (err) {
    // The steer input was accepted (user message inserted) before the failure;
    // do not reclassify a delivered-then-failed steer as undelivered. The main
    // turn's terminal cleanup owns active-tool state.
    throw err;
  }
}

export async function cancelPrompt(client: AcpClient, key: SessionKey): Promise<void> {
  const store = sessionStore.getState();
  try {
    // Raw session id extracted only at the transport boundary.
    await client.cancel(rawSessionId(key));
  } finally {
    // Cancel is a terminal: the turn is aborted, so still-active tools cannot
    // reach a normal completion and are marked failed. Clear in-flight; defer
    // the streaming clear to the running-aware helper so a server-reported
    // running turn is not falsely cleared.
    store.failActiveToolCalls(key);
    acpStore.getState().updateSession(key, { inFlightPrompt: undefined });
    clearStreamingIfNotRunning(key);
  }
}
