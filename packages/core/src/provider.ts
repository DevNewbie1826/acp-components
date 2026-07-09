import { AcpClient } from './client/AcpClient';
import type { ExtMethodHandler, ExtNotificationHandler } from './client/AcpClient';
import { acpStore, findWorkspaceBySession } from './store/acpStore';
import { sessionStore } from './store/sessionStore';
import { agentNoticeStore, type AgentNoticeKind } from './store/agentNoticeStore';
import { reconcileWorkspaceOnConnect } from './actions/sessions';
import type { ToolCallState } from './types';
import type { AgentConfig } from './types';
import type { RequestPermissionResponse, ClientCapabilities, ContentBlock } from '@agentclientprotocol/sdk';
import type { PermissionRequest } from './types';

function generateMsgId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

// ---------------------------------------------------------------------------
// Content chunk batching — reduces React re-render frequency during streaming
// by accumulating text chunks over a short window and applying them as a
// single merged update instead of firing on every individual chunk.
//
// Batching is scoped PER SESSION: each session owns its own buffer + flush
// timer, so a busy session running tool calls cannot interrupt another
// session's accumulation window. See `setupSessionUpdateHandler`.
// ---------------------------------------------------------------------------

const BATCH_WINDOW_MS = 16; // ~1 frame at 60 fps — imperceptible delay, aligned with display
const RECOVERED_IN_FLIGHT_IDLE_MS = 4000;
const UPDATED_AT_BUMP_MS = 1000;

/** Check whether a ContentBlock is a plain text block (suitable for batching). */
function isTextBlock(block: ContentBlock): block is ContentBlock & { type: 'text'; text: string } {
  return block.type === 'text' && !('annotations' in block && block.annotations != null);
}

/**
 * Bridge GJC wire identity onto typed core fields. The agent stamps the tool's
 * canonical name/kind on the ACP update's `_meta` (`gjcToolName` / `gjcToolKind`);
 * the provider copies them onto `sourceToolName` / `sourceToolKind` so the rest
 * of core (and the derive layer) can detect subagents from a typed field instead
 * of parsing the human-readable `title`. Only string values are bridged, so an
 * update without `_meta` yields no keys and never clobbers existing values.
 */
function gjcSourceFromMeta(update: {
  _meta?: Record<string, unknown> | null;
}): { sourceToolName?: string; sourceToolKind?: string } {
  const meta = update._meta;
  if (!meta) return {};
  const out: { sourceToolName?: string; sourceToolKind?: string } = {};
  if (typeof meta.gjcToolName === 'string') out.sourceToolName = meta.gjcToolName;
  if (typeof meta.gjcToolKind === 'string') out.sourceToolKind = meta.gjcToolKind;
  return out;
}

/**
 * Read the server-reported "running" flag from a session update's `_meta`.
 *
 * GJC stamps `_meta.running` (legacy alias `gjcRunning`) on session/update and
 * session_info_update notifications: `true` at turn start, `false` at every
 * terminal path. The provider consumes this into `SessionMeta.running` so a
 * long quiet running session stays busy until the terminal signal clears it.
 * Returns `undefined` when absent so a prior observation is preserved rather
 * than clobbered.
 */
function runningFromUpdateMeta(update: {
  _meta?: Record<string, unknown> | null;
}): boolean | undefined {
  const m = update._meta;
  if (!m) return undefined;
  if (m.running === true || m.gjcRunning === true) return true;
  if (m.running === false || m.gjcRunning === false) return false;
  return undefined;
}
/**
 * Read the canonical GJC event timestamp from a session update's `_meta`.
 *
 * GJC stamps `_meta.gjcTimestampMs` (a unix-epoch millisecond number) on every
 * session/update notification so the UI can order/label events by the moment
 * the agent produced them rather than when the chunk happened to flush. This is
 * ADDITIVE: it is read only when present and finite, and the core `Date.now()`
 * fallback remains the source of truth for non-GJC agents. The value is threaded
 * through the message-creation paths (`appendContent` / `appendThought` /
 * `upsertToolCall` / `setPlan`) where it is consumed ONLY when a brand-new
 * message is created (an update to an existing message preserves its original
 * timestamp), so a timestamp never regresses mid-stream.
 */
function gjcTimestampMsFromMeta(update: {
  _meta?: Record<string, unknown> | null;
}): number | undefined {
  const m = update._meta;
  if (!m) return undefined;
  const ts = m.gjcTimestampMs;
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : undefined;
}

/**
 * Route GJC-scoped extension notifications (`gjc/*`) into the core notice store.
 *
 * This is intentionally additive: the composed ext-notification wrapper (see
 * `registerAgent`) still forwards every notification to the host
 * `onExtNotification` handler. Non-`gjc/*` methods are ignored internally.
 */
export function dispatchInternalExtNotification(
  method: string,
  params: Record<string, unknown>,
): void {
  if (!method.startsWith('gjc/')) return;

  const methodKind = method.slice('gjc/'.length);
  const kind: AgentNoticeKind =
    methodKind === 'notice' ||
    methodKind === 'phase' ||
    methodKind === 'subagent_steer' ||
    methodKind === 'unknown'
      ? methodKind
      : 'unknown';

  agentNoticeStore.getState().addNotice({
    id: generateMsgId(),
    method,
    kind,
    sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
    level: typeof params.level === 'string' ? params.level : undefined,
    phase: typeof params.phase === 'string' ? params.phase : undefined,
    message: params.message,
    params,
    timestamp: Date.now(),
  });
}

export interface MultiAgentProviderOptions {
  agents: AgentConfig[];
  onExtMethod?: ExtMethodHandler;
  onExtNotification?: ExtNotificationHandler;
}

export interface MultiAgentProviderInstance {
  ready: boolean;
  subscribe(fn: () => void): () => void;
  destroy(): void;
  getClient(agentId: string): AcpClient | null;
  addAgent(config: AgentConfig): Promise<void>;
  removeAgent(agentId: string): Promise<void>;
}

function setupSessionUpdateHandler(client: AcpClient): () => void {
  // Track the current messageId for each session+role.
  // Only contiguous chunks of the same type reuse an id; intervening messages clear it.
  const lastMsgIdBySession = new Map<string, Record<string, string>>();

  // --- Per-session chunk batching ---
  // Each session owns its own buffer + flush timer, so a busy session's
  // tool calls cannot interrupt another session's accumulated text.
  interface ChunkBatch {
    messageId: string;
    role: 'agent' | 'user';
    /** Whether this batch targets `appendContent` or `appendThought`. */
    batchType: 'content' | 'thought';
    /** Accumulated text for text-type blocks only. Non-text blocks are NOT batched. */
    mergedText: string;
    /**
     * Canonical GJC event timestamp (`_meta.gjcTimestampMs`) captured at enqueue
     * time and replayed on flush. Consumed only when the flush creates a
     * brand-new message, so it never regresses an existing message's timestamp.
     */
    timestampMs?: number;
  }
  interface SessionBatcher {
    /** Keyed by "messageId:role:batchType" */
    buffer: Map<string, ChunkBatch>;
    timer: ReturnType<typeof setTimeout> | null;
  }
  /** Holds only sessions with pending text to flush; removed after flushing to avoid leaks. */
  const batchers = new Map<string, SessionBatcher>();
  const recoveredIdleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const updatedAtBumpThrottle = new Map<string, number>();

  function makeBatchKey(messageId: string, role: string, batchType: 'content' | 'thought'): string {
    return `${messageId}:${role}:${batchType}`;
  }

  /** Flush and clear a session's batcher (timer + buffer). No-op when absent. */
  function flushSessionBatcher(sessionId: string): void {
    const batcher = batchers.get(sessionId);
    if (!batcher) return;
    if (batcher.timer) {
      clearTimeout(batcher.timer);
      batcher.timer = null;
    }
    if (batcher.buffer.size === 0) {
      batchers.delete(sessionId);
      return;
    }

    const store = sessionStore.getState();
    for (const [, batch] of batcher.buffer) {
      const block: ContentBlock = {
        type: 'text',
        text: batch.mergedText,
        _meta: null,
        annotations: null,
      };
      if (batch.batchType === 'content') {
        store.appendContent(sessionId, batch.messageId, batch.role, block, batch.timestampMs);
      } else {
        store.appendThought(sessionId, batch.messageId, batch.role, block, batch.timestampMs);
      }
    }
    batcher.buffer.clear();
    batchers.delete(sessionId);
  }

  function scheduleFlush(sessionId: string, batcher: SessionBatcher): void {
    if (batcher.timer) return;
    batcher.timer = setTimeout(() => flushSessionBatcher(sessionId), BATCH_WINDOW_MS);
  }

  /**
   * Clear a session's recovered/busy state on a TERMINAL signal
   * (`_meta.running=false`, prompt response, or stopReason): stop streaming,
   * drop the in-flight/recovery payload, consume the terminal `running`
   * flag, and complete any still-active tool calls — a normal turn end
   * finalizes in-flight tools. Distinct from the heartbeat: this is an
   * explicit end-of-turn clear, not a false-idle timeout kill.
   */
  function clearRunningState(sessionId: string): void {
    const t = recoveredIdleTimers.get(sessionId);
    if (t) {
      clearTimeout(t);
      recoveredIdleTimers.delete(sessionId);
    }
    // `_meta.running=false` (or a prompt success) is a NORMAL terminal: any
    // tool call still pending/in_progress is considered completed, not failed.
    sessionStore.getState().completeActiveToolCalls(sessionId);
    sessionStore.getState().setIsStreaming(sessionId, false);
    acpStore.getState().updateSession(sessionId, {
      inFlightPrompt: undefined,
      running: false,
      status: 'loaded',
      disabledReason: undefined,
    });
  }

  /**
   * Bump `SessionMeta.updatedAt` on a coarse activity transition so the session
   * list reflects last activity. Throttled per session to avoid re-render
   * storms during fast streaming; the first transition within the window bumps
   * immediately and subsequent ones are coalesced.
   */
  function bumpUpdatedAt(sessionId: string): void {
    const now = Date.now();
    const last = updatedAtBumpThrottle.get(sessionId) ?? 0;
    if (now - last < UPDATED_AT_BUMP_MS) return;
    updatedAtBumpThrottle.set(sessionId, now);
    acpStore.getState().updateSession(sessionId, { updatedAt: new Date(now).toISOString() });
  }

  function updateSessionUpdatedAtIfNewer(sessionId: string, updatedAt: string | undefined): void {
    if (!updatedAt) return;
    const cwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
    const current = cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(sessionId)?.updatedAt : undefined;
    if (!current || updatedAt >= current) {
      acpStore.getState().updateSession(sessionId, { updatedAt });
    }
  }

  function markRecoveredInFlightActivity(sessionId: string): void {
    const cwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
    const meta = cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(sessionId) : undefined;
    // Only sessions with an in-flight/recovering payload participate in the
    // heartbeat safety net. A normally-prompted session is cleared by the
    // prompt-response path; a running session discovered via session/list is
    // kept busy by its `running` flag (cleared by `_meta.running=false`).
    if (!meta?.inFlightPrompt) return;
    sessionStore.getState().setIsStreaming(sessionId, true);
    // Reset the recovered heartbeat on every update (keep-alive): as long as
    // the agent streams progress, the session stays busy and the timer is
    // continually pushed out so it never fires.
    const existing = recoveredIdleTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    recoveredIdleTimers.set(sessionId, setTimeout(() => {
      recoveredIdleTimers.delete(sessionId);
      // Sustained silence after the keep-alive window. Do NOT false-idle-kill a
      // session the server still reports as running — it stays busy until an
      // explicit terminal signal (`_meta.running=false`, prompt response, or
      // stopReason) clears it via clearRunningState. Sessions NOT reported
      // running (e.g. non-GJC agents) use this silence as the clearing fallback.
      const curCwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
      const cur = curCwd ? acpStore.getState().workspaces.get(curCwd)?.sessions.get(sessionId) : undefined;
      if (cur?.running === true) return;
      clearRunningState(sessionId);
    }, RECOVERED_IN_FLIGHT_IDLE_MS));
  }

  /**
   * Enqueue a text content/thought chunk for batched processing.
   * Non-text blocks must be applied directly after calling flushSessionBatcher(sessionId) first
   * to preserve message ordering.
   */
  function enqueueTextChunk(
    sessionId: string,
    messageId: string,
    role: 'agent' | 'user',
    batchType: 'content' | 'thought',
    text: string,
    timestampMs?: number,
  ): void {
    let batcher = batchers.get(sessionId);
    if (!batcher) {
      batcher = { buffer: new Map(), timer: null };
      batchers.set(sessionId, batcher);
    }
    const key = makeBatchKey(messageId, role, batchType);
    const existing = batcher.buffer.get(key);
    if (existing) {
      existing.mergedText += text;
    } else {
      batcher.buffer.set(key, { messageId, role, batchType, mergedText: text, timestampMs });
    }
    scheduleFlush(sessionId, batcher);
  }

  /** Flush all pending text and clear timers during teardown. */
  function destroyAllBatchers(): void {
    for (const sessionId of [...batchers.keys()]) {
      flushSessionBatcher(sessionId);
    }
    batchers.clear();
    for (const timer of recoveredIdleTimers.values()) clearTimeout(timer);
    recoveredIdleTimers.clear();
    updatedAtBumpThrottle.clear();
  }

  function resolveMsgId(sessionId: string, role: string, messageId?: string): string {
    // Chunks with an explicit messageId use it directly and refresh the cache.
    if (messageId) {
      if (!lastMsgIdBySession.has(sessionId)) lastMsgIdBySession.set(sessionId, {});
      lastMsgIdBySession.get(sessionId)![role] = messageId;
      return messageId;
    }

    // Reuse the cached id when a contiguous chunk stream omits messageId.
    const tracked = lastMsgIdBySession.get(sessionId)?.[role];
    if (tracked) return tracked;

    // No cached id exists; create and cache a new one.
    const newId = generateMsgId();
    if (!lastMsgIdBySession.has(sessionId)) lastMsgIdBySession.set(sessionId, {});
    lastMsgIdBySession.get(sessionId)![role] = newId;
    return newId;
  }

  function clearMsgIdCache(sessionId: string, ...roles: string[]) {
    const cache = lastMsgIdBySession.get(sessionId);
    if (!cache) return;
    for (const role of roles) delete cache[role];
    if (Object.keys(cache).length === 0) lastMsgIdBySession.delete(sessionId);
  }

  const unsubSession = client.onSessionUpdate((notification) => {
    const { sessionId, update } = notification;
    const store = sessionStore.getState();
    store.ensureSession(sessionId);
    // Consume the server-reported running flag from this update's `_meta` into
    // SessionMeta.running. `running=true` keeps the session busy (streaming on);
    // `running=false` is a terminal signal cleared via clearRunningState — NOT
    // a false-idle timeout kill.
    const running = runningFromUpdateMeta(update);
    if (running === true) {
      acpStore.getState().updateSession(sessionId, { running: true });
      sessionStore.getState().setIsStreaming(sessionId, true);
    } else if (running === false) {
      clearRunningState(sessionId);
      bumpUpdatedAt(sessionId);
    }
    markRecoveredInFlightActivity(sessionId);
    // Canonical GJC event timestamp (additive; Date.now() fallback for non-GJC).
    const gjcTs = gjcTimestampMsFromMeta(update);

    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        // Agent output breaks user/thought chunk continuity.
        bumpUpdatedAt(sessionId);
        clearMsgIdCache(sessionId, 'user', 'thought');
        if ('content' in update && update.content) {
          const msgId = resolveMsgId(sessionId, 'agent', (update as { messageId?: string }).messageId);
          if (isTextBlock(update.content)) {
            enqueueTextChunk(sessionId, msgId, 'agent', 'content', update.content.text, gjcTs);
          } else {
            // Non-text block (e.g. tool_use, tool_result) — flush batched text first
            flushSessionBatcher(sessionId);
            store.appendContent(sessionId, msgId, 'agent', update.content, gjcTs);
          }
        }
        break;
      case 'user_message_chunk':
        // User output breaks agent/thought chunk continuity.
        bumpUpdatedAt(sessionId);
        clearMsgIdCache(sessionId, 'agent', 'thought');
        if ('content' in update && update.content) {
          const msgId = resolveMsgId(sessionId, 'user', (update as { messageId?: string }).messageId);
          if (isTextBlock(update.content)) {
            enqueueTextChunk(sessionId, msgId, 'user', 'content', update.content.text, gjcTs);
          } else {
            flushSessionBatcher(sessionId);
            store.appendContent(sessionId, msgId, 'user', update.content, gjcTs);
          }
        }
        break;
      case 'agent_thought_chunk':
        // Thought output breaks user/agent chunk continuity.
        bumpUpdatedAt(sessionId);
        clearMsgIdCache(sessionId, 'user', 'agent');
        if ('content' in update && update.content) {
          const msgId = resolveMsgId(sessionId, 'thought', (update as { messageId?: string }).messageId);
          if (isTextBlock(update.content)) {
            enqueueTextChunk(sessionId, msgId, 'agent', 'thought', update.content.text, gjcTs);
          } else {
            flushSessionBatcher(sessionId);
            store.appendThought(sessionId, msgId, 'agent', update.content, gjcTs);
          }
        }
        break;
      case 'tool_call':
        // Flush any batched text chunks before processing tool call (ordering)
        bumpUpdatedAt(sessionId);
        flushSessionBatcher(sessionId);
        // Tool calls break all role chunk continuity.
        clearMsgIdCache(sessionId, 'user', 'agent', 'thought');
        store.upsertToolCall(sessionId, {
          toolCallId: update.toolCallId,
          title: update.title,
          content: update.content || [],
          locations: update.locations,
          status: update.status,
          kind: update.kind,
          rawInput: update.rawInput,
          rawOutput: update.rawOutput,
          // Bridge GJC wire identity (_meta.gjcToolName/gjcToolKind) onto typed
          // core fields so subagent detection never parses the title.
          ...gjcSourceFromMeta(update),
        }, gjcTs);
        break;
      case 'tool_call_update':
        // Flush any batched text chunks before processing tool call update (ordering)
        bumpUpdatedAt(sessionId);
        flushSessionBatcher(sessionId);
        // Tool call updates break all role chunk continuity.
        clearMsgIdCache(sessionId, 'user', 'agent', 'thought');
        {
          const updateData: Record<string, unknown> = {};
          if (update.content !== undefined) updateData['content'] = update.content;
          if (update.status !== undefined) updateData['status'] = update.status;
          if (update.rawOutput !== undefined) updateData['rawOutput'] = update.rawOutput;
          if (update.title) updateData['title'] = update.title;
          if (update.locations !== undefined) updateData['locations'] = update.locations;
          if (update.kind !== undefined) updateData['kind'] = update.kind;
          if (update.rawInput !== undefined) updateData['rawInput'] = update.rawInput;
          // Bridge GJC wire identity onto typed core fields. Only set when present
          // so an update without _meta preserves the existing sourceToolName/Kind.
          const gjcSource = gjcSourceFromMeta(update);
          if (gjcSource.sourceToolName !== undefined) updateData['sourceToolName'] = gjcSource.sourceToolName;
          if (gjcSource.sourceToolKind !== undefined) updateData['sourceToolKind'] = gjcSource.sourceToolKind;
          store.updateToolCall(sessionId, update.toolCallId, updateData as Partial<ToolCallState>);
        }
        break;
      case 'plan':
        // Flush any batched text chunks before processing plan (ordering)
        flushSessionBatcher(sessionId);
        // Plan updates break all role chunk continuity.
        clearMsgIdCache(sessionId, 'user', 'agent', 'thought');
        store.setPlan(sessionId, update.entries, gjcTs);
        break;
      case 'session_info_update': {
        const patch: Record<string, string | undefined> = {};
        if ('title' in update) patch.title = update.title ?? undefined;
        if (Object.keys(patch).length > 0) acpStore.getState().updateSession(sessionId, patch);
        if ('updatedAt' in update) updateSessionUpdatedAtIfNewer(sessionId, update.updatedAt ?? undefined);
        break;
      }
      case 'usage_update':
        store.setUsage(sessionId, update);
        break;
      case 'config_option_update':
        store.setConfigOptions(sessionId, update.configOptions);
        break;
      case 'available_commands_update':
        store.setAvailableCommands(sessionId, update.availableCommands);
        break;
    }
  });

  return () => {
    unsubSession();
    destroyAllBatchers();
  };
}

function buildCapabilities(
  clientCapabilities: ClientCapabilities | undefined,
): ClientCapabilities | undefined {
  return clientCapabilities;
}

export function createAcpProvider({ agents, onExtMethod, onExtNotification }: MultiAgentProviderOptions): MultiAgentProviderInstance {
  const scopedExtMethodHandler = onExtMethod;
  const scopedExtNotificationHandler = onExtNotification;
  const scopedClientRegistry = new Map<string, AcpClient>();
  const scopedCleanupFns = new Map<string, () => void>();
  let permissionIdCounter = 0;
  const scopedRecoveringInFlight = new Set<string>();
  // --- Provider-owned reconnect restore epoch / backoff / dedupe ---
  // Restores are driven ONLY by agent connect/reconnect and workspace
  // hydration — never by arbitrary store mutations — so active-session UI
  // effects cannot cause repeated load loops from the core side. A flapping
  // transport must not re-drive a session/list + load/resume storm on every
  // cycle either:
  //   - Epoch: incremented on every connect; a restore scheduled under a stale
  //     epoch is abandoned once a newer connect supersedes it.
  //   - Backoff: each rapid reconnect grows the next restore delay
  //     exponentially; a restore that completes without an intervening
  //     disconnect resets it. The very first connect has no delay.
  //   - Dedupe: `scopedRecoveringInFlight` keeps a single in-flight restore per
  //     agent/session (cleared on disconnect, kept on success).
  const RESTORE_BACKOFF_BASE_MS = 1000;
  const RESTORE_BACKOFF_MAX_MS = 30_000;
  const restoreAttemptsByAgent = new Map<string, number>();
  const restoreEpochByAgent = new Map<string, number>();

  function backoffDelayMs(attempts: number): number {
    if (attempts <= 0) return 0;
    return Math.min(RESTORE_BACKOFF_BASE_MS * 2 ** (attempts - 1), RESTORE_BACKOFF_MAX_MS);
  }

  /**
   * Fail every still-active tool call owned by `agentId` and clear that agent's
   * streaming/in-flight session state. Used on disconnect / transport close: a
   * dead transport cannot report a tool's terminal status, so in-flight tools are
   * marked failed (never silently left busy). Completed tools are untouched; the
   * server-reported `running` flag is preserved for the next reconciliation.
   */
  function failActiveToolsForAgent(agentId: string): void {
    const state = acpStore.getState();
    const sessStore = sessionStore.getState();
    const seen = new Set<string>();
    for (const ws of state.workspaces.values()) {
      for (const meta of ws.sessions.values()) {
        if (meta.agentId !== agentId || seen.has(meta.id)) continue;
        seen.add(meta.id);
        sessStore.failActiveToolCalls(meta.id);
        sessStore.setIsStreaming(meta.id, false);
        // Clear the locally-tracked in-flight marker over the dead transport.
        acpStore.getState().updateSession(meta.id, { inFlightPrompt: undefined });
      }
    }
  }

  /**
   * Schedule (or run) the per-agent reconnect restore under a fresh epoch. A
   * flapping connection defers the restore by the current backoff; a stable
   * first connect runs immediately. A restore whose epoch was superseded by a
   * later reconnect — or whose client disconnected before the timer fired — is
   * abandoned.
   */
  function scheduleRestoreForAgent(agentId: string, client: AcpClient): void {
    const epoch = (restoreEpochByAgent.get(agentId) ?? 0) + 1;
    restoreEpochByAgent.set(agentId, epoch);
    const delay = backoffDelayMs(restoreAttemptsByAgent.get(agentId) ?? 0);
    const run = (): void => {
      if (restoreEpochByAgent.get(agentId) !== epoch) return; // superseded
      if (client.status !== 'connected') return;              // disconnected again
      void reconcileAndRestoreAgent(agentId, client);
    };
    if (delay <= 0) {
      run();
    } else {
      setTimeout(run, delay);
    }
  }

  function restoreSessionsForAgent(agentId: string, client: AcpClient): void {
    const state = acpStore.getState();
    for (const ws of state.workspaces.values()) {
      for (const meta of ws.sessions.values()) {
        if (meta.agentId !== agentId) continue;
        if (meta.status === 'expired' || meta.status === 'unavailable') continue;
        const shouldRestore = meta.loaded || !!meta.inFlightPrompt || meta.running === true;
        if (!shouldRestore) continue;
        const key = `${agentId}\0${meta.id}`;
        if (scopedRecoveringInFlight.has(key)) continue;
        scopedRecoveringInFlight.add(key);
        void restoreSession(client, meta.id, meta.cwd, key);
      }
    }
  }

  /**
   * On (re)connect: await per-workspace `session/list` reconciliation so the
   * fresh list (with server-reported `_meta.running` flags) is in the store
   * BEFORE recovery, then restore every previously loaded session plus every
   * server-reported running session. Reconcile governs active-session selection
   * (deriveActiveSessionId); this never overrides it.
   */
  async function reconcileAndRestoreAgent(agentId: string, client: AcpClient): Promise<void> {
    const epoch = restoreEpochByAgent.get(agentId) ?? 0;
    const cwds = [...acpStore.getState().workspaces.keys()];
    for (const cwd of cwds) {
      // Abandon a restore superseded by a newer reconnect mid-reconcile so a
      // flapping transport cannot pile up concurrent list/load passes.
      if (restoreEpochByAgent.get(agentId) !== epoch) return;
      try {
        await reconcileWorkspaceOnConnect(client, agentId, cwd);
      } catch {
        // reconcileWorkspaceOnConnect is non-throwing (transient failures mark
        // sessions unverified), but guard so one workspace can't abort the rest.
      }
    }
    if (restoreEpochByAgent.get(agentId) !== epoch) return;
    restoreSessionsForAgent(agentId, client);
    // Restore completed without an intervening disconnect/reconnect: reset the
    // reconnect backoff so a later, genuinely-new reconnect is not penalized for
    // old flapping.
    restoreAttemptsByAgent.delete(agentId);
  }

  /**
   * Capability-safe re-attachment after a reconnect. `session/load` is preferred
   * so the agent replays authoritative history before we reattach; `resume` is
   * the fallback when load is unsupported. Streaming is primed only for sessions
   * reported as running/in-flight, and terminal `_meta.running=false` clears it.
   */
  async function restoreSession(client: AcpClient, sessionId: string, cwd: string, key: string): Promise<void> {
    sessionStore.getState().ensureSession(sessionId);
    const metaBeforeRestore = (() => {
      const cwdBeforeRestore = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
      return cwdBeforeRestore
        ? acpStore.getState().workspaces.get(cwdBeforeRestore)?.sessions.get(sessionId)
        : undefined;
    })();
    const shouldPrimeStreaming = !!metaBeforeRestore?.inFlightPrompt || metaBeforeRestore?.running === true;
    sessionStore.getState().setIsStreaming(sessionId, shouldPrimeStreaming);
    acpStore.getState().updateSession(sessionId, {
      status: 'recovering',
      disabledReason: 'Restoring session after reconnect',
    });
    try {
      await client.ensureConnected();
      // Prefer `session/load` (replays authoritative history) over `session/resume`
      // so a stale/partial local store is replaced before reattaching to the
      // still-running stream; fall back to resume only when load is unsupported.
      if (client.canLoadSession()) {
        sessionStore.getState().resetSession(sessionId);
        await client.loadSession(sessionId, cwd);
      } else if (client.canResumeSession()) {
        await client.resumeSession(sessionId, cwd);
      } else {
        throw new Error('Agent cannot load or resume running sessions after reconnect');
      }
      acpStore.getState().updateSession(sessionId, {
        loaded: true,
        status: 'loaded',
        disabledReason: undefined,
      });
    } catch (err) {
      sessionStore.getState().setIsStreaming(sessionId, false);
      acpStore.getState().updateSession(sessionId, {
        status: 'unavailable',
        disabledReason: err instanceof Error ? err.message : 'Failed to restore running session after reconnect',
      });
      // Release the guard on failure so a transient error can be retried on a
      // later store change. On success the guard is deliberately KEPT so the
      // workspace-subscribe path does not re-restore an already-reattached
      // session; it is cleared on disconnect (see the status handler).
      scopedRecoveringInFlight.delete(key);
    }
  }

  function scopedSetupPermissionHandler(client: AcpClient): void {
    client.setPermissionHandler((req) => {
      const sessStore = sessionStore.getState();
      const sessionId = req.sessionId;
      // Route to the session OWNER only (keyed per-session, never broadcast).
      const ownerCwd = findWorkspaceBySession(acpStore.getState().workspaces, sessionId);
      return new Promise<RequestPermissionResponse>((resolve) => {
        // Clear the provider-state flag only when no further permission request
        // remains pending for this session.
        const clearProviderFlag = (): void => {
          const remaining =
            sessionStore.getState().sessions.get(sessionId)?.pendingPermissions.length ?? 0;
          if (remaining === 0 && ownerCwd) {
            acpStore.getState().updateSession(sessionId, { hasPendingPermission: false });
          }
        };
        const permissionReq: PermissionRequest = {
          id: `perm_${++permissionIdCounter}`,
          sessionId,
          toolCall: req.toolCall,
          options: req.options,
          resolve: (optionId: string) => {
            sessStore.removePermissionRequest(sessionId, permissionReq.id);
            clearProviderFlag();
            resolve({ outcome: { outcome: 'selected', optionId } });
          },
          reject: () => {
            sessStore.removePermissionRequest(sessionId, permissionReq.id);
            clearProviderFlag();
            resolve({ outcome: { outcome: 'cancelled' } });
          },
        };
        // NEVER silently drop a backend-originated request: always surface it so
        // a dialog can render, even for sessions the client does not yet know.
        sessStore.ensureSession(sessionId);
        sessStore.addPermissionRequest(sessionId, permissionReq);
        // Connected to provider state: flag the OWNING session so provider-level
        // subscribers render a dialog indicator (unknown sessions still surface
        // above but carry no owner to flag).
        if (ownerCwd) {
          acpStore.getState().updateSession(sessionId, {
            hasPendingPermission: true,
            updatedAt: new Date().toISOString(),
          });
        }
      });
    });
  }

  function registerAgent(config: AgentConfig): void {
    const client = new AcpClient();

    // Register client immediately so getClient works before any connect.
    scopedClientRegistry.set(config.id, client);

    // Status handler — drives store status updates (disconnected → connecting → connected).
    const unsubStatus = client.onStatusChange((status) => {
      acpStore.getState().updateAgent(config.id, { status });
      // On (re)connect — including the first server-fresh boot after
      // /api/workspaces has hydrated the store — reconcile every workspace from
      // ACP `session/list`. Browser storage is never a session source.
      if (status === 'connected') {
        // Reconcile every workspace from a fresh ACP `session/list` (with
        // server-reported `_meta.running` flags) BEFORE restoring loaded/running
        // sessions. Scheduled under a per-agent epoch with reconnect backoff
        // (see scheduleRestoreForAgent) so a flapping transport cannot churn
        // restore storms; fire-and-forget here since the status handler is sync.
        // Reconcile governs active-session selection (deriveActiveSessionId);
        // this never overrides it.
        scheduleRestoreForAgent(config.id, client);
      } else if (status === 'disconnected') {
        // Release this agent's restore guard so its sessions can be re-restored
        // on the next connect. (Keyed by agentId so a multi-agent provider never
        // clears another agent's guard.)
        for (const k of [...scopedRecoveringInFlight]) {
          if (k.startsWith(`${config.id}\0`)) scopedRecoveringInFlight.delete(k);
        }
        // Arm exponential backoff for the next reconnect so a flapping transport
        // does not immediately re-drive a restore storm.
        restoreAttemptsByAgent.set(config.id, (restoreAttemptsByAgent.get(config.id) ?? 0) + 1);
        // A dead transport cannot report a tool's terminal status: treat the
        // close as terminal and fail every still-active tool call owned by this
        // agent, clearing streaming/in-flight state so sessions do not appear
        // perpetually busy over a closed connection.
        failActiveToolsForAgent(config.id);
      }
    });

    // Session update handler
    const unsubSession = setupSessionUpdateHandler(client);

    // Permission handler
    scopedSetupPermissionHandler(client);

    // Extension handlers
    if (scopedExtMethodHandler) {
      client.setExtMethodHandler(scopedExtMethodHandler);
    }
    // Composed ext-notification handler: route GJC-scoped (`gjc/*`) notifications
    // into the internal notice store, then ALWAYS forward to the host handler.
    // Host delivery is never swallowed — existing onExtNotification behavior is
    // preserved.
    client.setExtNotificationHandler((method, params) => {
      dispatchInternalExtNotification(method, params);
      scopedExtNotificationHandler?.(method, params);
    });

    scopedCleanupFns.set(config.id, () => {
      unsubStatus();
      unsubSession();
    });

    // Configure LAZY connect: storing the config opens no transport. The first
    // real client operation triggers AcpClient.ensureConnected(), which
    // connect()s + initialize()s exactly once and invokes this hook so the
    // store is populated with agentInfo/capabilities/authMethods.
    const mergedCaps = buildCapabilities(config.clientCapabilities);
    client.setLazyConnect(config.transport, config.clientInfo, mergedCaps, (initRes) => {
      acpStore.getState().updateAgent(config.id, {
        agentInfo: client.agentInfo,
        capabilities: client.capabilities,
        authMethods: initRes.authMethods ?? [],
      });
    });
  }

  let ready = false;
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const fn of listeners) fn();
  }

  // Auto-refresh sessions when new workspaces are added
  const knownCwds = new Set<string>();

  function refreshWorkspaceSessions(cwd: string): void {
    void (async () => {
      for (const [agentId, client] of scopedClientRegistry) {
        // Server-fresh boot requirement: a workspace known by the server must
        // drive ACP session discovery even in a new browser profile. This may
        // start the shared backend so `session/list` can be authoritative.
        if (client.status !== 'connected') {
          try {
            await client.ensureConnected();
          } catch {
            continue;
          }
        }
        if (!client.capabilities?.sessionCapabilities?.list) continue;
        await reconcileWorkspaceOnConnect(client, agentId, cwd);
        restoreSessionsForAgent(agentId, client);
      }
    })();
  }

  // Register all agents in the store as DISCONNECTED and wire each client +
  // lazy-connect config. No transport opens until either server-known workspaces
  // need ACP `session/list` reconciliation or a direct client operation runs.
  for (const config of agents) {
    acpStore.getState().addAgent({
      id: config.id,
      name: config.name,
      status: 'disconnected',
      agentInfo: null,
      capabilities: null,
      authMethods: [],
    });
    registerAgent(config);
  }

  // Flip ready on the next microtask so subscribers registered synchronously
  // after construction still observe the transition, then reconcile any
  // workspaces that the host seeded before provider construction (the web demo
  // loads /api/workspaces before mounting AcpProvider).
  Promise.resolve().then(() => {
    if (!ready) {
      ready = true;
      notify();
      for (const [cwd] of acpStore.getState().workspaces) {
        knownCwds.add(cwd);
        refreshWorkspaceSessions(cwd);
      }
    }
  });

  const unsubWorkspace = acpStore.subscribe((state) => {
    // Restores are driven ONLY by connect/reconnect (scheduleRestoreForAgent)
    // and workspace hydration (refreshWorkspaceSessions). This subscribe handler
    // detects ADDED workspaces so a freshly-hydrated workspace reconciles its
    // sessions once. It deliberately does NOT restore on arbitrary store
    // mutations: active-session UI effects and per-message updates mutate the
    // store continuously, and restoring on every mutation caused reconnect churn
    // / repeated load loops from the core side. The restore dedupe
    // (scopedRecoveringInFlight) and per-agent epoch guard the rest.
    for (const [cwd] of state.workspaces) {
      if (!knownCwds.has(cwd)) {
        knownCwds.add(cwd);
        if (ready) {
          refreshWorkspaceSessions(cwd);
        }
      }
    }
    // Detect removed workspaces
    for (const cwd of knownCwds) {
      if (!state.workspaces.has(cwd)) {
        knownCwds.delete(cwd);
      }
    }
  });

  async function addAgent(config: AgentConfig): Promise<void> {
    acpStore.getState().addAgent({
      id: config.id,
      name: config.name,
      status: 'disconnected',
      agentInfo: null,
      capabilities: null,
      authMethods: [],
    });

    // Lazy: register client + handlers + lazy-connect config only. The first
    // real operation on this client will connect+initialize.
    registerAgent(config);
  }

  async function removeAgent(agentId: string): Promise<void> {
    const client = scopedClientRegistry.get(agentId);
    if (client) {
      client.disconnect();
      scopedClientRegistry.delete(agentId);
    }

    const cleanup = scopedCleanupFns.get(agentId);
    if (cleanup) {
      cleanup();
      scopedCleanupFns.delete(agentId);
    }

    acpStore.getState().removeAgent(agentId);
  }

  return {
    get ready() { return ready; },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    destroy() {
      unsubWorkspace();
      for (const [, cleanup] of scopedCleanupFns) cleanup();
      scopedCleanupFns.clear();
      scopedRecoveringInFlight.clear();
      restoreAttemptsByAgent.clear();
      restoreEpochByAgent.clear();
      for (const [, client] of scopedClientRegistry) client.disconnect();
      scopedClientRegistry.clear();
      listeners.clear();
      // Handlers are released with their closures; no explicit clearing needed.
    },
    getClient: (agentId: string) => scopedClientRegistry.get(agentId) ?? null,
    addAgent,
    removeAgent,
  };
}
