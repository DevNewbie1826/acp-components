import type { ToolCallStatus } from '@agentclientprotocol/sdk';
import type {
  ConnectionStatus,
  SessionActivity,
  SessionStatus,
  ToolCallState,
} from '../types';

/**
 * GJC tool names that spawn or drive a subagent. When an active tool call's
 * typed `sourceToolName` matches one of these, the session is reported as
 * `running_subagent` rather than `running_tool`.
 *
 * Detection is keyed on the typed `sourceToolName` (bridged from
 * `_meta.gjcToolName` by the provider) — NEVER on parsing the human-readable
 * tool `title`.
 *
 * - `task`     — spawns a subagent that runs to completion (GJC TaskTool).
 * - `subagent` — manages / awaits / resumes detached subagents (GJC SubagentTool).
 */
export const SUBAGENT_TOOL_NAMES: readonly string[] = ['task', 'subagent'];

const SUBAGENT_TOOL_NAME_SET: ReadonlySet<string> = new Set(SUBAGENT_TOOL_NAMES);

/**
 * A tool call is "active" while it is still running: `pending` (queued, not
 * yet started) or `in_progress` (executing). `completed` and `failed` calls are
 * NOT active and do not contribute to `running_tool` / `running_subagent`.
 */
export function isActiveTool(status: ToolCallStatus | undefined | null): boolean {
  return status === 'pending' || status === 'in_progress';
}

/**
 * True when the typed source tool name is a known subagent-spawning tool.
 * Uses `sourceToolName` only — no title parsing.
 */
export function isSubagentToolName(sourceToolName: string | undefined | null): boolean {
  return typeof sourceToolName === 'string' && SUBAGENT_TOOL_NAME_SET.has(sourceToolName);
}

/** Inputs to {@link deriveSessionActivity}. Plain values only — the function is
 * pure and trivially testable without a store or transport. */
export interface DeriveSessionActivityInput {
  /** Session lifecycle/recovery status (SessionMeta.status). */
  status?: SessionStatus;
  /** Whether the session is loaded into the agent (SessionMeta.loaded). */
  loaded: boolean;
  /** Owning agent's connection status (AgentConnection.status). */
  connectionStatus: ConnectionStatus;
  /** Whether the agent is currently streaming output for this session. */
  isStreaming: boolean;
  /** Whether a backend permission request is awaiting a user decision. */
  hasPendingPermission: boolean;
  /** Pending tool calls for the session (e.g. SessionData.pendingToolCalls). */
  toolCalls?: ReadonlyArray<ToolCallState>;
  /** Server-reported "session is running" flag (SessionMeta.running, bridged from `_meta.running`). When `true` the session is busy running a turn even with no visible streaming or active tool call. */
  running?: boolean;
}

/**
 * Derive the UI-facing {@link SessionActivity} for a session from raw state.
 *
 * Precedence (highest → lowest), per the approved stabilization plan:
 *   failed → expired → unavailable → recovering → loading →
 *   disconnected(loaded) → reconnecting(loaded) → unverified/unloaded →
 *   waiting_permission → running_subagent → running_tool → responding → idle
 *
 * - `running` (SessionMeta.running, from `_meta.running`) is consumed after
 *   permission/tool precedence: a server-reported running session stays
 *   `responding` (busy) even while quiet, until a terminal signal clears it.
 *
 * - `failed` mirrors a hard connection `error` (agent unreachable/broken),
 *   which is reported regardless of load state.
 * - `connecting` + `loaded` is reported as `reconnecting` (a loaded session
 *   re-establishing its transport), per the plan's `connecting+loaded =>
 *   reconnecting` contract.
 *
 * Lifecycle/connection states always take precedence over activity states and
 * NEVER degrade to `idle`: a session that is mid-load, disconnected, or
 * unverified is never reported as idle even when no tool is running and the
 * agent is not streaming.
 */
export function deriveSessionActivity(input: DeriveSessionActivityInput): SessionActivity {
  const { status, loaded, connectionStatus, isStreaming, hasPendingPermission, toolCalls = [], running } = input;

  // --- Lifecycle / connection states (never degrade to idle) ---

  // Hard connection failure — highest precedence, regardless of load state.
  if (connectionStatus === 'error') return 'failed';
  if (status === 'expired') return 'expired';
  if (status === 'unavailable') return 'unavailable';
  if (status === 'recovering') return 'recovering';
  if (status === 'loading') return 'loading';
  // A loaded session whose transport dropped is `disconnected` (idle-reconnect);
  // a loaded session that is (re)connecting is `reconnecting`.
  if (loaded && connectionStatus === 'disconnected') return 'disconnected';
  if (loaded && connectionStatus === 'connecting') return 'reconnecting';
  // Known locally but not loaded into the agent — not yet usable as a live session.
  if (!loaded || status === 'unverified') return 'unverified';

  // --- Activity states (session is loaded + connected) ---

  if (hasPendingPermission) return 'waiting_permission';

  const activeToolCalls = toolCalls.filter((tc) => isActiveTool(tc.status));
  if (activeToolCalls.some((tc) => isSubagentToolName(tc.sourceToolName))) {
    return 'running_subagent';
  }
  if (activeToolCalls.length > 0) return 'running_tool';

  // The agent is busy running a turn: either actively streaming output OR the
  // server reports the session as running (`_meta.running`). A long quiet
  // running session stays `responding` until a terminal signal clears `running`.
  if (isStreaming || running === true) return 'responding';

  return 'idle';
}
