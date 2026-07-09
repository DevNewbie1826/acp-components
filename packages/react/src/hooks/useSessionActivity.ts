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
  SessionId,
  SessionStatus,
  ConnectionStatus,
  ToolCallState,
} from '@acp-components/core';
import { useAcpStore } from './useAcpStore';
import { useSessionIsStreaming, useSessionPendingToolCalls } from './useSession';

/**
 * Derived, protocol-honest current-session status.
 *
 * Consumes the core activity layer (`deriveSessionActivity` / `SessionActivity`)
 * plus the typed `sourceToolName` on `ToolCallState` (GJC wire identity via
 * `_meta.gjcToolName`, surfaced by the GJC mapper). Subagent/task detection is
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
  isStreaming: false,
  hasPendingPermission: false,
  pendingPermissionCount: 0,
  pendingPermissionToolTitle: null,
  activeToolCall: null,
  isActiveSubagent: false,
  lastDeliveryFailed: false,
};

export function useSessionActivity(sessionId: SessionId | null): SessionActivityResult {
  // --- Session lifecycle meta (acpStore: workspaces → sessions → SessionMeta) ---
  const status = useAcpStore<SessionStatus | undefined>((s) => {
    if (!sessionId) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.status;
    }
    return undefined;
  });
  const loaded = useAcpStore<boolean>((s) => {
    if (!sessionId) return false;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.loaded;
    }
    return false;
  });
  const disabledReason = useAcpStore<string | undefined>((s) => {
    if (!sessionId) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.disabledReason;
    }
    return undefined;
  });
  const running = useAcpStore<boolean | undefined>((s) => {
    if (!sessionId) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.running;
    }
    return undefined;
  });

  // --- Owning agent connection status (acpStore) ---
  const connectionStatus = useAcpStore<ConnectionStatus>((s) => {
    if (!sessionId) return 'disconnected';
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return s.agents.get(meta.agentId)?.status ?? 'disconnected';
    }
    return 'disconnected';
  });

  // --- Live session runtime (sessionStore) ---
  const isStreaming = useSessionIsStreaming(sessionId);
  const pendingToolCalls = useSessionPendingToolCalls(sessionId);
  const hasPendingPermission = useStore(sessionStore, (s) => {
    if (!sessionId) return false;
    return (s.sessions.get(sessionId)?.pendingPermissions.length ?? 0) > 0;
  });
  const pendingPermissionCount = useStore(sessionStore, (s) => {
    if (!sessionId) return 0;
    return s.sessions.get(sessionId)?.pendingPermissions.length ?? 0;
  });
  const pendingPermissionToolTitle = useStore(sessionStore, (s) => {
    if (!sessionId) return null;
    const req = s.sessions.get(sessionId)?.pendingPermissions[0];
    return req?.toolCall?.title ?? null;
  });
  // Last user-authored message delivery state (no allocation: returns boolean).
  const lastDeliveryFailed = useStore(sessionStore, (s) => {
    if (!sessionId) return false;
    const msgs = s.sessions.get(sessionId)?.messages;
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

  if (!sessionId) return NULL_RESULT;

  return {
    activity,
    connectionStatus,
    loaded,
    status,
    disabledReason,
    isStreaming,
    hasPendingPermission,
    pendingPermissionCount,
    pendingPermissionToolTitle,
    activeToolCall,
    isActiveSubagent,
    lastDeliveryFailed,
  };
}
