import { AcpClient } from './client/AcpClient';
import { acpStore, findWorkspaceBySessionKey } from './store/acpStore';
import { sessionStore } from './store/sessionStore';
import { agentNoticeStore, type AgentNoticeKind } from './store/agentNoticeStore';
import { reconcileWorkspaceOnConnect, cacheAgentConfigOptions } from './actions/sessions';
import { sessionKey, rawSessionId } from './identity';
import type { SessionKey } from './identity';
import type { ToolCallState } from './types';
import type { AgentConfig } from './types';
import type { PermissionRequest } from './types';
import type {
  RequestPermissionResponse,
  ClientCapabilities,
  ContentBlock,
  SessionInfo,
} from '@agentclientprotocol/sdk';

/** NUL separator used by {@link SessionKey}; mirrors `identity.ts`. */
const NUL = '\u0000';

function generateMsgId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Content chunk batching — reduces React re-render frequency during streaming
// by accumulating text chunks over a short window and applying them as a
// single merged update instead of firing on every individual chunk.
//
// Batching is scoped PER SESSION (composite SessionKey): each session owns its
// own buffer + flush timer, so a busy session running tool calls cannot
// interrupt another session's accumulation window — including a different
// agent that happens to share a raw transport session id. See
// `setupSessionUpdateHandler`.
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
 * Host-callable router: the AcpClient does not surface inbound extension
 * notifications, so the provider no longer auto-wires this. A host that receives
 * `gjc/*` notifications through its own transport hook calls this to deposit
 * them in the notice store (owner-scoped via the optional `agentId`).
 * Non-`gjc/*` methods are ignored. Notices are indexed by composite
 * {@link SessionKey} so two agents sharing a raw session id keep disjoint
 * notice histories.
 */
export function dispatchInternalExtNotification(
  method: string,
  params: Record<string, unknown>,
  agentId?: string,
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

  agentNoticeStore.getState().addNotice(
    {
      id: generateMsgId(),
      method,
      kind,
      sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
      level: typeof params.level === 'string' ? params.level : undefined,
      phase: typeof params.phase === 'string' ? params.phase : undefined,
      message: params.message,
      params,
      timestamp: Date.now(),
    },
    agentId,
  );
}

export interface MultiAgentProviderOptions {
  agents: AgentConfig[];
  /**
   * Server-proven workspace root discovered during unscoped `session/list`
   * discovery. Core materializes the workspace bucket directly; this callback
   * lets the web host PERSIST the root so it survives reloads, WITHOUT core
   * depending on HTTP. Fired once per unique discovered cwd per discovery pass.
   */
  onDiscoveredCwd?: (agentId: string, cwd: string) => void;
}

export interface MultiAgentProviderInstance {
  ready: boolean;
  subscribe(fn: () => void): () => void;
  destroy(): void;
  getClient(agentId: string): AcpClient | null;
  addAgent(config: AgentConfig): Promise<void>;
  removeAgent(agentId: string): Promise<void>;
  /**
   * Authoritative, owner-scoped session deletion. Calls ACP `session/delete`;
   * after the ack it tombstones the composite `(agentId, rawSessionId)` key
   * BEFORE local removal, then removes only that composite row + transcript and
   * runs a bounded full-list verification. The tombstone is filtered in every
   * reconcile so the session cannot resurrect or cross-delete another agent's
   * row that shares the raw id. Tombstones are cleared on `removeAgent`/`destroy`.
   */
  deleteSession(agentId: string, rawSessionId: string): Promise<void>;
}

function setupSessionUpdateHandler(client: AcpClient, agentId: string): () => void {
  // Track the current messageId for each session+role.
  // Only contiguous chunks of the same type reuse an id; intervening messages clear it.
  // Keyed by composite SessionKey.
  const lastMsgIdBySession = new Map<SessionKey, Record<string, string>>();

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
  const batchers = new Map<SessionKey, SessionBatcher>();
  const recoveredIdleTimers = new Map<SessionKey, ReturnType<typeof setTimeout>>();
  const updatedAtBumpThrottle = new Map<SessionKey, number>();

  function makeBatchKey(messageId: string, role: string, batchType: 'content' | 'thought'): string {
    return `${messageId}:${role}:${batchType}`;
  }

  /** Flush and clear a session's batcher (timer + buffer). No-op when absent. */
  function flushSessionBatcher(key: SessionKey): void {
    const batcher = batchers.get(key);
    if (!batcher) return;
    if (batcher.timer) {
      clearTimeout(batcher.timer);
      batcher.timer = null;
    }
    if (batcher.buffer.size === 0) {
      batchers.delete(key);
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
        store.appendContent(key, batch.messageId, batch.role, block, batch.timestampMs);
      } else {
        store.appendThought(key, batch.messageId, batch.role, block, batch.timestampMs);
      }
    }
    batcher.buffer.clear();
    batchers.delete(key);
  }

  function scheduleFlush(key: SessionKey, batcher: SessionBatcher): void {
    if (batcher.timer) return;
    batcher.timer = setTimeout(() => flushSessionBatcher(key), BATCH_WINDOW_MS);
  }

  /**
   * Clear a session's recovered/busy state on a TERMINAL signal
   * (`_meta.running=false`, prompt response, or stopReason): stop streaming,
   * drop the in-flight/recovery payload, consume the terminal `running`
   * flag, and complete any still-active tool calls — a normal turn end
   * finalizes in-flight tools. Distinct from the heartbeat: this is an
   * explicit end-of-turn clear, not a false-idle timeout kill.
   *
   * Terminal precedence (highest → lowest): server `_meta.running=false` →
   * prompt success/cancel → recovered-silence (non-running only). A
   * server-reported `running=true` is authoritative busy state and is NEVER
   * cleared by this path; only an explicit `running=false` reaches here.
   */
  function clearRunningState(key: SessionKey): void {
    const t = recoveredIdleTimers.get(key);
    if (t) {
      clearTimeout(t);
      recoveredIdleTimers.delete(key);
    }
    // `_meta.running=false` (or a prompt success) is a NORMAL terminal: any
    // tool call still pending/in_progress is considered completed, not failed.
    sessionStore.getState().completeActiveToolCalls(key);
    sessionStore.getState().setIsStreaming(key, false);
    acpStore.getState().updateSession(key, {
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
  function bumpUpdatedAt(key: SessionKey): void {
    const now = Date.now();
    const last = updatedAtBumpThrottle.get(key) ?? 0;
    if (now - last < UPDATED_AT_BUMP_MS) return;
    updatedAtBumpThrottle.set(key, now);
    acpStore.getState().updateSession(key, { updatedAt: new Date(now).toISOString() });
  }

  function updateSessionUpdatedAtIfNewer(key: SessionKey, updatedAt: string | undefined): void {
    if (!updatedAt) return;
    const cwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
    const current = cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(key)?.updatedAt : undefined;
    if (!current || updatedAt >= current) {
      acpStore.getState().updateSession(key, { updatedAt });
    }
  }

  function markRecoveredInFlightActivity(key: SessionKey): void {
    const cwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
    const meta = cwd ? acpStore.getState().workspaces.get(cwd)?.sessions.get(key) : undefined;
    // Only sessions with an in-flight/recovering payload participate in the
    // heartbeat safety net. A normally-prompted session is cleared by the
    // prompt-response path; a running session discovered via session/list is
    // kept busy by its `running` flag (cleared by `_meta.running=false`).
    if (!meta?.inFlightPrompt) return;
    sessionStore.getState().setIsStreaming(key, true);
    // Reset the recovered heartbeat on every update (keep-alive): as long as
    // the agent streams progress, the session stays busy and the timer is
    // continually pushed out so it never fires.
    const existing = recoveredIdleTimers.get(key);
    if (existing) clearTimeout(existing);
    recoveredIdleTimers.set(key, setTimeout(() => {
      recoveredIdleTimers.delete(key);
      // Sustained silence after the keep-alive window. Recovered-silence clears
      // ONLY non-running agents: a server-reported `running=true` session stays
      // busy until an explicit terminal signal (`_meta.running=false`, prompt
      // response, or stopReason) clears it via clearRunningState.
      const curCwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
      const cur = curCwd ? acpStore.getState().workspaces.get(curCwd)?.sessions.get(key) : undefined;
      if (cur?.running === true) return;
      clearRunningState(key);
    }, RECOVERED_IN_FLIGHT_IDLE_MS));
  }

  /**
   * Enqueue a text content/thought chunk for batched processing.
   * Non-text blocks must be applied directly after calling flushSessionBatcher(key) first
   * to preserve message ordering.
   */
  function enqueueTextChunk(
    key: SessionKey,
    messageId: string,
    role: 'agent' | 'user',
    batchType: 'content' | 'thought',
    text: string,
    timestampMs?: number,
  ): void {
    let batcher = batchers.get(key);
    if (!batcher) {
      batcher = { buffer: new Map(), timer: null };
      batchers.set(key, batcher);
    }
    const batchKey = makeBatchKey(messageId, role, batchType);
    const existing = batcher.buffer.get(batchKey);
    if (existing) {
      existing.mergedText += text;
    } else {
      batcher.buffer.set(batchKey, { messageId, role, batchType, mergedText: text, timestampMs });
    }
    scheduleFlush(key, batcher);
  }

  /** Flush all pending text and clear timers during teardown. */
  function destroyAllBatchers(): void {
    for (const key of [...batchers.keys()]) {
      flushSessionBatcher(key);
    }
    batchers.clear();
    for (const timer of recoveredIdleTimers.values()) clearTimeout(timer);
    recoveredIdleTimers.clear();
    updatedAtBumpThrottle.clear();
  }

  function resolveMsgId(key: SessionKey, role: string, messageId?: string): string {
    // Chunks with an explicit messageId use it directly and refresh the cache.
    if (messageId) {
      if (!lastMsgIdBySession.has(key)) lastMsgIdBySession.set(key, {});
      lastMsgIdBySession.get(key)![role] = messageId;
      return messageId;
    }

    // Reuse the cached id when a contiguous chunk stream omits messageId.
    const tracked = lastMsgIdBySession.get(key)?.[role];
    if (tracked) return tracked;

    // No cached id exists; create and cache a new one.
    const newId = generateMsgId();
    if (!lastMsgIdBySession.has(key)) lastMsgIdBySession.set(key, {});
    lastMsgIdBySession.get(key)![role] = newId;
    return newId;
  }

  function clearMsgIdCache(key: SessionKey, ...roles: string[]) {
    const cache = lastMsgIdBySession.get(key);
    if (!cache) return;
    for (const role of roles) delete cache[role];
    if (Object.keys(cache).length === 0) lastMsgIdBySession.delete(key);
  }

  const unsubSession = client.onSessionUpdate((notification) => {
    const { update } = notification;
    // Derive the composite owner-exact key from EVERY notification immediately.
    // The raw transport sessionId is never used as a store key.
    const key = sessionKey(agentId, notification.sessionId);
    const store = sessionStore.getState();
    store.ensureSession(key);
    // Consume the server-reported running flag from this update's `_meta` into
    // SessionMeta.running. `running=true` keeps the session busy (streaming on);
    // `running=false` is a terminal signal cleared via clearRunningState — NOT
    // a false-idle timeout kill.
    const running = runningFromUpdateMeta(update);
    if (running === true) {
      acpStore.getState().updateSession(key, { running: true });
      sessionStore.getState().setIsStreaming(key, true);
    } else if (running === false) {
      clearRunningState(key);
      bumpUpdatedAt(key);
    }
    markRecoveredInFlightActivity(key);
    // Canonical GJC event timestamp (additive; Date.now() fallback for non-GJC).
    const gjcTs = gjcTimestampMsFromMeta(update);

    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        // Agent output breaks user/thought chunk continuity.
        bumpUpdatedAt(key);
        clearMsgIdCache(key, 'user', 'thought');
        if ('content' in update && update.content) {
          const msgId = resolveMsgId(key, 'agent', (update as { messageId?: string }).messageId);
          if (isTextBlock(update.content)) {
            enqueueTextChunk(key, msgId, 'agent', 'content', update.content.text, gjcTs);
          } else {
            // Non-text block (e.g. tool_use, tool_result) — flush batched text first
            flushSessionBatcher(key);
            store.appendContent(key, msgId, 'agent', update.content, gjcTs);
          }
        }
        break;
      case 'user_message_chunk':
        // User output breaks agent/thought chunk continuity.
        bumpUpdatedAt(key);
        clearMsgIdCache(key, 'agent', 'thought');
        if ('content' in update && update.content) {
          const msgId = resolveMsgId(key, 'user', (update as { messageId?: string }).messageId);
          if (isTextBlock(update.content)) {
            enqueueTextChunk(key, msgId, 'user', 'content', update.content.text, gjcTs);
          } else {
            flushSessionBatcher(key);
            store.appendContent(key, msgId, 'user', update.content, gjcTs);
          }
        }
        break;
      case 'agent_thought_chunk':
        // Thought output breaks user/agent chunk continuity.
        bumpUpdatedAt(key);
        clearMsgIdCache(key, 'user', 'agent');
        if ('content' in update && update.content) {
          const msgId = resolveMsgId(key, 'thought', (update as { messageId?: string }).messageId);
          if (isTextBlock(update.content)) {
            enqueueTextChunk(key, msgId, 'agent', 'thought', update.content.text, gjcTs);
          } else {
            flushSessionBatcher(key);
            store.appendThought(key, msgId, 'agent', update.content, gjcTs);
          }
        }
        break;
      case 'tool_call':
        // Flush any batched text chunks before processing tool call (ordering)
        bumpUpdatedAt(key);
        flushSessionBatcher(key);
        // Tool calls break all role chunk continuity.
        clearMsgIdCache(key, 'user', 'agent', 'thought');
        store.upsertToolCall(key, {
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
        bumpUpdatedAt(key);
        flushSessionBatcher(key);
        // Tool call updates break all role chunk continuity.
        clearMsgIdCache(key, 'user', 'agent', 'thought');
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
          store.updateToolCall(key, update.toolCallId, updateData as Partial<ToolCallState>);
        }
        break;
      case 'plan':
        // Flush any batched text chunks before processing plan (ordering)
        flushSessionBatcher(key);
        // Plan updates break all role chunk continuity.
        clearMsgIdCache(key, 'user', 'agent', 'thought');
        store.setPlan(key, update.entries, gjcTs);
        break;
      case 'session_info_update': {
        const patch: Record<string, string | undefined> = {};
        if ('title' in update) patch.title = update.title ?? undefined;
        if (Object.keys(patch).length > 0) acpStore.getState().updateSession(key, patch);
        if ('updatedAt' in update) updateSessionUpdatedAtIfNewer(key, update.updatedAt ?? undefined);
        break;
      }
      case 'usage_update':
        store.setUsage(key, update);
        break;
      case 'config_option_update':
        // Bridge to BOTH the per-session config (SessionKey) and the owning
        // agent's config cache so selector surfaces without a session
        // (e.g. NewSessionView) stay in sync.
        store.setConfigOptions(key, update.configOptions);
        cacheAgentConfigOptions(agentId, update.configOptions);
        break;
      case 'available_commands_update':
        store.setAvailableCommands(key, update.availableCommands);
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

export function createAcpProvider({
  agents,
  onDiscoveredCwd,
}: MultiAgentProviderOptions): MultiAgentProviderInstance {
  const scopedDiscoveredCwd = onDiscoveredCwd;
  const scopedClientRegistry = new Map<string, AcpClient>();
  const scopedCleanupFns = new Map<string, () => void>();
  let permissionIdCounter = 0;
  const scopedRecoveringInFlight = new Set<SessionKey>();

  // Owner-scoped delete tombstones, keyed by composite SessionKey. Filtered in
  // EVERY reconcile (so a deleted session cannot resurrect) and cleared on
  // removeAgent/destroy. Two agents sharing a raw id keep disjoint tombstones.
  const tombstones = new Set<SessionKey>();
  const isTombstoned = (agentId: string, rawSessionId: string): boolean =>
    tombstones.has(sessionKey(agentId, rawSessionId));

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
    for (const ws of state.workspaces.values()) {
      for (const [key, meta] of ws.sessions) {
        if (meta.agentId !== agentId) continue;
        sessStore.failActiveToolCalls(key);
        sessStore.setIsStreaming(key, false);
        // Clear the locally-tracked in-flight marker over the dead transport.
        acpStore.getState().updateSession(key, { inFlightPrompt: undefined });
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
      for (const [key, meta] of ws.sessions) {
        if (meta.agentId !== agentId) continue;
        if (meta.status === 'expired' || meta.status === 'unavailable') continue;
        const shouldRestore = meta.loaded || !!meta.inFlightPrompt || meta.running === true;
        if (!shouldRestore) continue;
        // The composite SessionKey is the dedupe token (owner-exact).
        if (scopedRecoveringInFlight.has(key)) continue;
        scopedRecoveringInFlight.add(key);
        void restoreSession(client, key, meta.cwd);
      }
    }
  }

  /**
   * On (re)connect: run unscoped `session/list` discovery first (materializing
   * server-proven roots), then reconcile every host-KNOWN workspace as an
   * honest fallback, then restore every previously loaded session plus every
   * server-reported running session. Reconcile governs active-session selection
   * (deriveActiveSessionKey); this never overrides it.
   */
  async function reconcileAndRestoreAgent(agentId: string, client: AcpClient): Promise<void> {
    const epoch = restoreEpochByAgent.get(agentId) ?? 0;
    // Snapshot host-known workspaces BEFORE discovery so the fallback reconciles
    // only what the host already seeded (discovery handles server-proven roots).
    const knownCwds = [...acpStore.getState().workspaces.keys()];

    // 1. Unscoped paginated discovery (feeds global bucket/move reconcile;
    //    materializes only server-proven roots, never guesses).
    if (restoreEpochByAgent.get(agentId) === epoch) {
      await discoverSessionsGlobal(client, agentId);
    }

    // 2. Honest known-cwd fallback: refresh/expire each host-known workspace.
    //    Runs even if discovery was unsupported/ignored so a backend that does
    //    not honor unscoped semantics still reconciles known workspaces.
    for (const cwd of knownCwds) {
      // Abandon a restore superseded by a newer reconnect mid-reconcile so a
      // flapping transport cannot pile up concurrent list/load passes.
      if (restoreEpochByAgent.get(agentId) !== epoch) return;
      try {
        await reconcileWorkspaceOnConnect(client, agentId, cwd, { isTombstoned });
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
   * Unscoped paginated `session/list` discovery. Lists with NO cwd filter so
   * server-proven roots surface regardless of what the host already knows; each
   * complete list is fed to the global reconcile which buckets every session by
   * its OWN `s.cwd` and moves existing matching keys into the correct bucket.
   * Tombstoned sessions are filtered. An empty unscoped result is AMBIGUOUS
   * (agent has none vs unscoped unsupported): it is NOT fed as a complete list,
   * so local shells are never mass-expired here — that stays with the honest
   * per-cwd fallback. Never throws.
   */
  async function discoverSessionsGlobal(client: AcpClient, agentId: string): Promise<void> {
    if (!client.canListSessions()) return;
    let cursor: string | undefined;
    const all: SessionInfo[] = [];
    const discoveredCwds = scopedDiscoveredCwd ? new Set<string>() : null;
    try {
      do {
        const res = await client.listSessions(cursor, undefined);
        all.push(...res.sessions);
        if (discoveredCwds) {
          for (const s of res.sessions) {
            if (typeof s.cwd === 'string' && s.cwd) discoveredCwds.add(s.cwd);
          }
        }
        cursor = res.nextCursor ?? undefined;
      } while (cursor);
    } catch {
      // Backend ignored unscoped semantics or was unreachable: preserve the
      // honest known-cwd fallback and do not guess roots.
      return;
    }
    // Report server-proven roots so the web host can persist them without core
    // depending on HTTP.
    if (scopedDiscoveredCwd && discoveredCwds) {
      for (const cwd of discoveredCwds) scopedDiscoveredCwd(agentId, cwd);
    }
    if (all.length === 0) return;
    acpStore.getState().reconcileSessionsGlobal(all, agentId, null, { isTombstoned });
  }

  /**
   * Capability-safe re-attachment after a reconnect. `session/load` is preferred
   * so the agent replays authoritative history before we reattach; `resume` is
   * the fallback when load is unsupported. Streaming is primed only for sessions
   * reported as running/in-flight, and terminal `_meta.running=false` clears it.
   */
  async function restoreSession(client: AcpClient, key: SessionKey, cwd: string): Promise<void> {
    const sid = rawSessionId(key);
    sessionStore.getState().ensureSession(key);
    const metaBeforeRestore = (() => {
      const cwdBeforeRestore = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
      return cwdBeforeRestore
        ? acpStore.getState().workspaces.get(cwdBeforeRestore)?.sessions.get(key)
        : undefined;
    })();
    const shouldPrimeStreaming = !!metaBeforeRestore?.inFlightPrompt || metaBeforeRestore?.running === true;
    sessionStore.getState().setIsStreaming(key, shouldPrimeStreaming);
    acpStore.getState().updateSession(key, {
      status: 'recovering',
      disabledReason: 'Restoring session after reconnect',
    });
    try {
      await client.ensureConnected();
      // Prefer `session/load` (replays authoritative history) over `session/resume`
      // so a stale/partial local store is replaced before reattaching to the
      // still-running stream; fall back to resume only when load is unsupported.
      if (client.canLoadSession()) {
        sessionStore.getState().resetSession(key);
        await client.loadSession(sid, cwd);
      } else if (client.canResumeSession()) {
        await client.resumeSession(sid, cwd);
      } else {
        throw new Error('Agent cannot load or resume running sessions after reconnect');
      }
      acpStore.getState().updateSession(key, {
        loaded: true,
        status: 'loaded',
        disabledReason: undefined,
      });
    } catch (err) {
      sessionStore.getState().setIsStreaming(key, false);
      acpStore.getState().updateSession(key, {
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

  function scopedSetupPermissionHandler(client: AcpClient, agentId: string): void {
    client.setPermissionHandler((req) => {
      const sessStore = sessionStore.getState();
      // Derive the composite owner-exact key from the request immediately.
      const key = sessionKey(agentId, req.sessionId);
      // Route to the session OWNER only (keyed per-session, never broadcast).
      const ownerCwd = findWorkspaceBySessionKey(acpStore.getState().workspaces, key);
      return new Promise<RequestPermissionResponse>((resolve) => {
        // Clear the provider-state flag only when no further permission request
        // remains pending for this session.
        const clearProviderFlag = (): void => {
          const remaining =
            sessionStore.getState().sessions.get(key)?.pendingPermissions.length ?? 0;
          if (remaining === 0 && ownerCwd) {
            acpStore.getState().updateSession(key, { hasPendingPermission: false });
          }
        };
        const permissionReq: PermissionRequest = {
          id: `perm_${++permissionIdCounter}`,
          sessionId: req.sessionId,
          toolCall: req.toolCall,
          options: req.options,
          resolve: (optionId: string) => {
            sessStore.removePermissionRequest(key, permissionReq.id);
            clearProviderFlag();
            resolve({ outcome: { outcome: 'selected', optionId } });
          },
          reject: () => {
            sessStore.removePermissionRequest(key, permissionReq.id);
            clearProviderFlag();
            resolve({ outcome: { outcome: 'cancelled' } });
          },
        };
        // NEVER silently drop a backend-originated request: always surface it so
        // a dialog can render, even for sessions the client does not yet know.
        sessStore.ensureSession(key);
        sessStore.addPermissionRequest(key, permissionReq);
        // Connected to provider state: flag the OWNING session so provider-level
        // subscribers render a dialog indicator (unknown sessions still surface
        // above but carry no owner to flag).
        if (ownerCwd) {
          acpStore.getState().updateSession(key, {
            hasPendingPermission: true,
            updatedAt: new Date().toISOString(),
          });
        }
      });
    });
  }

  /**
   * Bounded full-list verification after an ACP delete ack. Confirms the agent
   * no longer echoes the id. Best-effort and NEVER fails the delete: a stale
   * echo warns but stays success (the tombstone filters it); an unsupported or
   * failing list treats the ack as authoritative.
   */
  async function verifyDeletion(client: AcpClient, agentId: string, rawId: string): Promise<void> {
    if (!client.canListSessions()) return; // unsupported → ack authoritative
    for (const delay of [250, 1000, 4000]) {
      await sleep(delay);
      try {
        // Unscoped full list (the deleted session could be in any cwd).
        let cursor: string | undefined;
        let stillEchoed = false;
        do {
          const res = await client.listSessions(cursor, undefined);
          if (res.sessions.some((s) => s.sessionId === rawId)) {
            stillEchoed = true;
            break;
          }
          cursor = res.nextCursor ?? undefined;
        } while (cursor);
        if (!stillEchoed) return; // confirmed gone
        // Stale echo: warn but stay success (tombstone filters it on reconcile).
        console.warn(
          `[acp] session ${rawId} still echoed by agent ${agentId} after delete; tombstoned locally`,
        );
      } catch {
        // List failed: treat the ACP delete ack as authoritative.
        return;
      }
    }
    // Retries exhausted with a persistent stale echo: already warned; the
    // tombstone keeps it filtered. The delete remains a success.
  }

  async function deleteSession(agentId: string, rawSessionId: string): Promise<void> {
    const client = scopedClientRegistry.get(agentId) ?? null;
    if (!client) throw new Error(`Agent ${agentId} not found`);
    const key = sessionKey(agentId, rawSessionId);
    // Authoritative ACP delete. Throws if unsupported/offline so the UI surfaces
    // an explicit error instead of faking OK.
    await client.deleteSession(rawSessionId);
    // Ack received: tombstone the composite key BEFORE local removal so a later
    // reconcile cannot resurrect it (filtered owner-aware in every reconcile).
    tombstones.add(key);
    // Remove ONLY this composite row + transcript. Never touches another agent's
    // row even if it shares the raw id (tombstone + stores are owner-scoped).
    acpStore.getState().removeSession(key);
    sessionStore.getState().removeSession(key);
    // Bounded verification (best-effort, never fails the delete).
    await verifyDeletion(client, agentId, rawSessionId);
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
        // Discovery + reconcile + restore, scheduled under a per-agent epoch
        // with reconnect backoff (see scheduleRestoreForAgent) so a flapping
        // transport cannot churn restore storms; fire-and-forget here since the
        // status handler is sync. Reconcile governs active-session selection
        // (deriveActiveSessionKey); this never overrides it.
        scheduleRestoreForAgent(config.id, client);
      } else if (status === 'disconnected') {
        // Release this agent's restore guard so its sessions can be re-restored
        // on the next connect. (Keyed by composite SessionKey so a multi-agent
        // provider never clears another agent's guard.)
        for (const k of [...scopedRecoveringInFlight]) {
          if (k.startsWith(`${config.id}${NUL}`)) scopedRecoveringInFlight.delete(k);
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

    // Session update handler (owner-scoped via config.id).
    const unsubSession = setupSessionUpdateHandler(client, config.id);

    // Permission handler (owner-scoped via config.id).
    scopedSetupPermissionHandler(client, config.id);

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
        await reconcileWorkspaceOnConnect(client, agentId, cwd, { isTombstoned });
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

    // Clear this agent's owner-scoped tombstones (the store drops its sessions).
    for (const k of [...tombstones]) {
      if (k.startsWith(`${agentId}${NUL}`)) tombstones.delete(k);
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
      tombstones.clear();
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
    deleteSession,
  };
}
