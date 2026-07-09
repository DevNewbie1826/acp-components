import type {
  ContentBlock,
  SessionId,
  SessionInfo,
  StopReason,
  ToolCall,
  ToolCallUpdate,
  ToolCallContent,
  Implementation,
  AgentCapabilities,
  SessionUpdate,
  PermissionOption,
  ClientCapabilities,
  PlanEntry,
  AuthMethod,
  AvailableCommand,
  PromptResponse,
  UsageUpdate,
  SessionConfigOption,
  PromptCapabilities,
  SessionConfigSelectOptions,
  SessionConfigSelectGroup,
  AuthMethodEnvVar,
  ToolCallLocation,
  ToolKind,
} from '@agentclientprotocol/sdk';
export { RequestError } from '@agentclientprotocol/sdk';
import type { AcpTransport } from '../transport/types';
import type { SessionKey } from '../identity';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type MessagePart =
  | { type: 'content'; content: ContentBlock[] }
  | { type: 'thought'; thought: ContentBlock[]; expanded?: boolean }
  | { type: 'tool_calls'; toolCalls: ToolCallState[] }
  | { type: 'plan'; plan: PlanEntry[] };

export interface Message {
  id: string;
  role: 'user' | 'agent' | 'system';
  parts: MessagePart[];
  timestamp: number;
  stopReason?: StopReason;
  /**
   * Delivery state for user-authored messages. Absent (treated as sent) for
   * legacy/agent messages and for prompts that reached a valid session.
   * `'failed'` marks a user message whose prompt never reached a valid session
   * (e.g. session-not-found after a reconnect) so the UI can offer retry and
   * the input is not silently treated as delivered.
   */
  delivery?: 'failed';
}

export interface ToolCallState extends ToolCall {
  /** UI-only expanded state — not sent over the wire */
  expanded?: boolean;
  /**
   * Typed source tool name — the canonical identity of the tool that produced
   * this call (e.g. the GJC tool name). Bridged from the ACP update's
   * `_meta.gjcToolName` by the provider so subagent detection is keyed on a
   * typed field and NEVER relies on parsing the human-readable `title`.
   */
  sourceToolName?: string;
  /**
   * Optional typed source tool kind hint (e.g. a GJC-specific kind). Bridged from
   * `_meta.gjcToolKind` by the provider. Distinct from the protocol-level
   * `kind` (ToolKind), which is agent-reported and coarse-grained.
   */
  sourceToolKind?: string;
}

export interface Session extends SessionInfo {
  messages: Message[];
  isStreaming: boolean;
}

export interface AcpClientConfig {
  transport: TransportConfig;
  clientInfo?: Implementation;
}

export type TransportConfig =
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'websocket'; url: string }
  | { type: 'custom'; transport: AcpTransport };

/**
 * Lifecycle / recovery status for a session, sufficient for the UI to render
 * disabled reasons and distinguish a live-loaded session from one that is
 * mid-load, recovering after a reconnect, expired (gone on the agent), or
 * unavailable/unverified.
 *
 * - `loaded`      — loaded into the client and active in the agent.
 * - `loading`     — a load is in progress.
 * - `recovering`  — a transient failure occurred and a capability-safe
 *                   reconciliation (load/resume/list) is being attempted.
 * - `unverified`  — known locally but NOT confirmed against the agent: either
 *                   discovered via `session/list` but not loaded, or preserved
 *                   across a transient failure (agent/list unreachable) so the
 *                   shell survives a server restart without faking success.
 * - `expired`     — confirmed gone on the agent (session-not-found, or absent
 *                   from a complete `session/list`). Local metadata is retained
 *                   for recovery but the session is not usable as-is.
 * - `unavailable` — reachable but unusable: a session operation failed with a
 *                   non-not-found error, or the agent is temporarily down.
 */
export type SessionStatus = 'loaded' | 'loading' | 'recovering' | 'unverified' | 'expired' | 'unavailable';

/**
 * Derived, UI-facing activity for a session — a pure function of lifecycle
 * status, connection status, streaming, pending permissions, and active tool
 * calls (see `deriveSessionActivity`).
 *
 * Lifecycle/connection states (`failed`, `expired`, `unavailable`, `recovering`,
 * `loading`, `disconnected`, `reconnecting`, `unverified`) always take
 * precedence over activity states and NEVER degrade to `idle`: a session that
 * is mid-load, disconnected, or unverified is never reported as idle even when
 * no tool is running and the agent is not streaming.
 */
export type SessionActivity =
  | 'idle'
  | 'responding'
  | 'running_tool'
  | 'running_subagent'
  | 'waiting_permission'
  | 'loading'
  | 'recovering'
  | 'unverified'
  | 'expired'
  | 'unavailable'
  | 'disconnected'
  | 'reconnecting'
  | 'failed';

export interface SessionMeta {
  id: SessionId;
  title?: string;
  cwd: string;
  updatedAt?: string;
  agentId: string;
  loaded: boolean;
  /** Recovery/lifecycle status. See {@link SessionStatus}. */
  status?: SessionStatus;
  /**
   * Human-readable reason the session is currently unusable/disabled (e.g.
   * "session/resume not supported by agent" or the backend error message).
   * Cleared whenever the session becomes usable again.
   */
  disabledReason?: string;
  /**
   * Undelivered prompt payload preserved across a transient failure (e.g.
   * session-not-found after a WS/backend reconnect) so the UI can retry
   * without losing the user's input. Cleared once a prompt reaches a valid
   * session.
   */
  pendingPrompt?: ContentBlock[];
  /**
   * Prompt payload that has already been submitted to the agent and is awaiting
   * completion. Persisted across browser reloads so the UI can reconnect to the
   * still-running ACP session instead of making the work appear stopped.
   */
  inFlightPrompt?: ContentBlock[];
  /**
   * True while a backend-originated permission request for this session is
   * awaiting a user decision. Connected to provider state so a dialog can
   * render; cleared once the request is resolved/denied.
   */
  hasPendingPermission?: boolean;
  /**
   * Server-reported "is this session actively running" flag, bridged from the
   * ACP `SessionInfo._meta.running` (and legacy `gjcRunning`) extensibility
   * key by the store's session-list reconciliation. Populated for sessions
   * discovered via `session/list` (including ones not yet loaded locally), so
   * the UI / active-session derivation can favour a still-running session after
   * a reconnect or app reload WITHOUT inventing a new ACP protocol field.
   * `undefined` when the agent did not report it.
   */
  running?: boolean;
}

export interface AgentConfig {
  id: string;
  name: string;
  transport: TransportConfig;
  clientInfo?: Implementation;
  clientCapabilities?: ClientCapabilities;
}

export interface AgentConnection {
  id: string;
  name: string;
  status: ConnectionStatus;
  agentInfo: Implementation | null;
  capabilities: AgentCapabilities | null;
  authMethods: AuthMethod[];
  /**
   * Agent-level cache of the most recently observed `configOptions`
   * (from NewSessionResponse / LoadSessionResponse / set_config_option).
   * Lets UI surfaces that don't yet have a sessionId (e.g. NewSessionView)
   * render model/mode selectors for this agent. May be empty before any
   * session has ever been created.
   */
  configOptions?: SessionConfigOption[];
}

export interface WorkspaceState {
  cwd: string;
  label?: string;
  sessions: Map<SessionKey, SessionMeta>;
  sessionListCursors: Map<string, string>;
}

/**
 * Owner-aware tombstone predicate for session-list mutation. A listed session
 * whose `(agentId, rawSessionId)` the host considers deleted/tombstoned is
 * skipped during list insertion — filtered out of core state WITHOUT core
 * importing provider/host deletion state. Defaults to "nothing tombstoned".
 */
export type IsTombstoned = (agentId: string, rawSessionId: SessionId) => boolean;

/** Options accepted by session-list mutation actions. */
export interface SessionListOptions {
  /** @see IsTombstoned */
  isTombstoned?: IsTombstoned;
}

export interface PermissionRequest {
  id: string;
  sessionId: SessionId;
  toolCall: ToolCallUpdate;
  options: Array<PermissionOption>;
  resolve: (optionId: string) => void;
  reject: () => void;
}

export interface FileTreeNode {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  children?: FileTreeNode[];
  /** Managed by fileTreeStore: whether this directory is expanded */
  expanded?: boolean;
  /** Managed by fileTreeStore: whether children have been loaded */
  loaded?: boolean;
  /** Platform-specific metadata (size, modified time, git status, etc.) */
  meta?: Record<string, unknown>;
}

/** Signature for a host-provided directory reader */
export type DirectoryReadHandler = (path: string) => Promise<FileTreeNode[]>;

/** Callbacks provided to the file watcher for reporting changes */
export interface FileTreeWatchCallbacks {
  /** Notify that a specific directory's contents changed */
  onDirectoryChanged: (cwd: string, dirPath: string) => void;
  /** Notify that an entire workspace needs refresh */
  onWorkspaceChanged: (cwd: string) => void;
}

/**
 * Handle returned by `Platform.watchFileTree` for per-workspace subscriptions.
 *
 * File-tree watching is per-workspace: a host typically opens one native watch
 * (e.g. an SSE stream / `fs.watch` / a Tauri event listener) per cwd. The host
 * creates the watcher once via `watchFileTree(callbacks)`, then the caller
 * subscribes each workspace as it appears and unsubscribes as it is removed,
 * finally calling `dispose()` to tear everything down.
 *
 * Each callback (`onDirectoryChanged` / `onWorkspaceChanged`) carries the cwd in
 * its payload, so the caller does not need to correlate subscriptions to events.
 */
export interface FileTreeWatcher {
  /** Begin watching a workspace cwd. Idempotent for the same cwd. */
  subscribe(cwd: string): void;
  /** Stop watching a workspace cwd. Idempotent / no-op if not subscribed. */
  unsubscribe(cwd: string): void;
  /** Stop all subscriptions and release resources. */
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Platform abstraction — atomic types consumed by the react-layer `Platform`
// interface (defined in `@acp-components/react`). core itself does not depend
// on React nor implement `Platform`; it only owns the shared primitive types
// so the interface and each host factory can compose them.
// ---------------------------------------------------------------------------

/** Host runtime kind */
export type PlatformKind = 'desktop' | 'web';

/** Operating system hint; `undefined` when the host cannot determine it */
export type PlatformOS = 'macos' | 'windows' | 'linux' | undefined;

/**
 * Async key-value storage. web wraps `localStorage`; tauri can back it with a
 * shell command or a settings file. `getItemSync` is optional and only used by
 * callers that need a synchronous read during React initialization (e.g.
 * locale detection); hosts that cannot provide it leave it undefined and
 * callers fall back to their own synchronous path.
 */
export interface PlatformStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  /** Optional synchronous read for init-time lookups; may be omitted. */
  getItemSync?(key: string): string | null;
}

/** Lifecycle status of an auto-updater */
export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'ready'
  | 'error';

/** Snapshot of the auto-updater's current state */
export interface UpdaterState {
  status: UpdaterStatus;
  /** Version available/installed, when known */
  version?: string;
  /** Error message when `status === 'error'` */
  error?: string;
  /** Download/install progress in the range 0..1, when applicable */
  progress?: number;
}

export type { ContentBlock, SessionId, SessionInfo, SessionUpdate, StopReason, ToolCall, ToolCallUpdate, ToolCallContent, Implementation, AgentCapabilities, PermissionOption, ClientCapabilities, PlanEntry, AuthMethod, AvailableCommand, PromptResponse, UsageUpdate, SessionConfigOption, PromptCapabilities, SessionConfigSelectOptions, SessionConfigSelectGroup, AuthMethodEnvVar, ToolCallLocation, ToolKind };
export type { SessionKey, SessionRef } from '../identity';
export { sessionKey, refFromSessionKey, rawSessionId } from '../identity';
