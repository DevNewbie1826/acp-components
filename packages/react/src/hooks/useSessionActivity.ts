import { useMemo } from 'react';
import { useStore } from 'zustand/react';
import {
  sessionStore,
  deriveSessionActivity,
  isActiveTool,
  isSubagentToolName,
} from '@acp-components/core';
import type {
  SessionActivity,
  SessionKey,
  SessionStatus,
  ConnectionStatus,
  ToolCallState,
} from '@acp-components/core';
import { useAcpStore } from './useAcpStore';
import { useSessionIsStreaming, useSessionPendingToolCalls } from './useSession';

/**
 * Derived, protocol-honest current-session status.
 *
 * Identity is the composite {@link SessionKey} (owner `agentId` + raw ACP
 * `sessionId`); two agents that independently reuse the same raw transport id
 * never collide here. The raw id stays transport-only — this hook never looks
 * anything up by raw id.
 *
 * Consumes the core activity layer (`deriveSessionActivity` / `SessionActivity`)
 * plus the typed `sourceToolName` on `ToolCallState`. Subagent/task detection is
 * performed with `isSubagentToolName(tc.sourceToolName)` — never by parsing the
 * tool title.
 *
 * Selection strategy: every Zustand selector below returns a PRIMITIVE
 * (string / boolean / number) so `Object.is` snapshots stay stable and we never
 * trigger object-allocation re-render loops. The returned object is assembled
 * once per render; only the slices that actually changed cause a re-render.
 */
export interface SessionActivityResult {
  /** Canonical derived activity (one of 13 states). */
  activity: SessionActivity;
  /** Owning agent connection status (also drives control availability). */
  connectionStatus: ConnectionStatus;
  /** Whether the session is loaded into the client/agent. */
  loaded: boolean;
  /** Recovery/lifecycle status from {@link SessionStatus}. */
  status: SessionStatus | undefined;
  /** Human-readable reason the session is unusable, if any. */
  disabledReason: string | undefined;
  /**
   * Honest, data-derived reason the session is currently busy, or `null` when
   * it is idle/quiet. Derived from the SAME activity inputs as `activity`
   * (pending permission tool + count, active subagent/tool title, streaming vs
   * server-reported running, loading/recovering/reconnecting). Never synthesizes
   * compaction or a fake running state — "running" only appears when the server
   * actually reports it.
   */
  busyReason: string | null;
  /** True while the agent is streaming a response. */
  isStreaming: boolean;
  /** True when a backend-originated permission request is awaiting a decision. */
  hasPendingPermission: boolean;
  /** Number of pending permission requests for this session. */
  pendingPermissionCount: number;
  /** Title of the first pending permission request's tool call, if any. */
  pendingPermissionToolTitle: string | null;
  /** Active tool call used for concise status detail (subagent-driving call preferred). */
  activeToolCall: ToolCallState | null;
  /** True when the tool call driving the activity is a subagent/task. */
  isActiveSubagent: boolean;
  /** True when the most recent user prompt failed to reach a valid session. */
  lastDeliveryFailed: boolean;
}

// Sentinel so callers can distinguish "no session" cheaply without allocating.
const NULL_RESULT: SessionActivityResult = {
  activity: 'idle',
  connectionStatus: 'disconnected',
  loaded: false,
  status: undefined,
  disabledReason: undefined,
  busyReason: null,
  isStreaming: false,
  hasPendingPermission: false,
  pendingPermissionCount: 0,
  pendingPermissionToolTitle: null,
  activeToolCall: null,
  isActiveSubagent: false,
  lastDeliveryFailed: false,
};

interface BusyReasonInput {
  activity: SessionActivity;
  isStreaming: boolean;
  running: boolean | undefined;
  hasPendingPermission: boolean;
  pendingPermissionCount: number;
  pendingPermissionToolTitle: string | null;
  activeToolCall: ToolCallState | null;
  activeToolCall: ToolCallState | null;
}

/**
 * One honest reason the session is busy, derived purely from current activity
 * inputs. Returns `null` for idle / disabled / disconnected states. Never
 * invents a cause: "running" appears ONLY when the server-reported `running`
 * flag is the reason `responding` persists without streaming.
 */
function busyReasonFor(input: BusyReasonInput): string | null {
  const {
    activity,
    isStreaming,
    running,
    hasPendingPermission,
    pendingPermissionCount,
    pendingPermissionToolTitle,
    activeToolCall,
  };
  } = input;
  switch (activity) {
    case 'waiting_permission': {
      if (!hasPendingPermission) return null;
      if (pendingPermissionCount > 1) {
        return pendingPermissionToolTitle
          ? `${pendingPermissionToolTitle} · ${pendingPermissionCount}`
          : String(pendingPermissionCount);
      }
      return pendingPermissionToolTitle;
    }
    case 'running_subagent':
    case 'running_tool': {
      // The active (subagent-preferred) tool call drives these states; surface
      // its concrete title. When the title is absent we leave the localized
      // state label (rendered by the caller) to stand on its own.
      return activeToolCall?.title ?? null;
    }
    case 'responding': {
      // `responding` while nothing streams is HONESTLY attributable only to the
      // server-reported running flag. Never synthesize compaction here.
      if (isStreaming) return null;
      return running === true ? 'Running' : null;
    }
    case 'loading':
    case 'recovering':
    case 'reconnecting':
      // The localized state label already conveys these; no extra detail.
      return null;
    default:
      return null;
  }
}

export function useSessionActivity(sessionKey: SessionKey | null): SessionActivityResult {
  // --- Session lifecycle meta (acpStore: workspaces → sessions → SessionMeta) ---
  // Looked up by composite SessionKey, never by raw transport id.
  const status = useAcpStore<SessionStatus | undefined>((s) => {
    if (!sessionKey) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionKey);
      if (meta) return meta.status;
    }
    return undefined;
  });
  const loaded = useAcpStore<boolean>((s) => {
    if (!sessionKey) return false;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionKey);
      if (meta) return meta.loaded;
    }
    return false;
  });
  const disabledReason = useAcpStore<string | undefined>((s) => {
    if (!sessionKey) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionKey);
      if (meta) return meta.disabledReason;
    }
    return undefined;
  });
  const running = useAcpStore<boolean | undefined>((s) => {
    if (!sessionKey) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionKey);
      if (meta) return meta.running;
    }
    return undefined;
  });

  // --- Owning agent connection status (acpStore) ---
  const connectionStatus = useAcpStore<ConnectionStatus>((s) => {
    if (!sessionKey) return 'disconnected';
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionKey);
      if (meta) return s.agents.get(meta.agentId)?.status ?? 'disconnected';
    }
    return 'disconnected';
  });

  // --- Live session runtime (sessionStore, keyed by SessionKey) ---
  const isStreaming = useSessionIsStreaming(sessionKey);
  const pendingToolCalls = useSessionPendingToolCalls(sessionKey);
  const hasPendingPermission = useStore(sessionStore, (s) => {
    if (!sessionKey) return false;
    return (s.sessions.get(sessionKey)?.pendingPermissions.length ?? 0) > 0;
  });
  const pendingPermissionCount = useStore(sessionStore, (s) => {
    if (!sessionKey) return 0;
    return s.sessions.get(sessionKey)?.pendingPermissions.length ?? 0;
  });
  const pendingPermissionToolTitle = useStore(sessionStore, (s) => {
    if (!sessionKey) return null;
    const req = s.sessions.get(sessionKey)?.pendingPermissions[0];
    return req?.toolCall?.title ?? null;
  });
  // Last user-authored message delivery state (no allocation: returns boolean).
  const lastDeliveryFailed = useStore(sessionStore, (s) => {
    if (!sessionKey) return false;
    const msgs = s.sessions.get(sessionKey)?.messages;
    if (!msgs) return false;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (m.role === 'user') return m.delivery === 'failed';
    }
    return false;
  });

  const activeToolCall = useMemo<ToolCallState | null>(() => {
    let firstActive: ToolCallState | null = null;
    for (const tc of pendingToolCalls) {
      if (!isActiveTool(tc.status)) continue;
      if (!firstActive) firstActive = tc;
      if (isSubagentToolName(tc.sourceToolName)) return tc;
    }
    return firstActive;
  }, [pendingToolCalls]);

  const isActiveSubagent = useMemo<boolean>(() => {
    const name = activeToolCall?.sourceToolName;
    return !!name && isSubagentToolName(name);
  }, [activeToolCall]);

  const activity = useMemo<SessionActivity>(
    () =>
      deriveSessionActivity({
        status,
        loaded,
        connectionStatus,
        isStreaming,
        hasPendingPermission,
        toolCalls: pendingToolCalls,
        running,
      }),
    [status, loaded, connectionStatus, isStreaming, hasPendingPermission, pendingToolCalls, running],
  );

  const busyReason = useMemo<string | null>(
    () =>
      busyReasonFor({
        activity,
        isStreaming,
        running,
        hasPendingPermission,
        pendingPermissionCount,
        pendingPermissionToolTitle,
        activeToolCall,
    }),
      }),
    [
      activity,
      isStreaming,
      running,
      hasPendingPermission,
      pendingPermissionCount,
      pendingPermissionToolTitle,
      activeToolCall,
    ],
  );

  if (!sessionKey) return NULL_RESULT;

  return {
    activity,
    connectionStatus,
    loaded,
    status,
    disabledReason,
    busyReason,
    isStreaming,
    hasPendingPermission,
    pendingPermissionCount,
    pendingPermissionToolTitle,
    activeToolCall,
    isActiveSubagent,
    lastDeliveryFailed,
  };
}
