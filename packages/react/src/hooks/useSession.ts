import { useStore } from 'zustand/react';
import { useShallow } from 'zustand/react/shallow';
import { sessionStore } from '@acp-components/core';
import type { Message, ToolCallState, PermissionRequest } from '@acp-components/core';
import type { SessionKey, PlanEntry, UsageUpdate, SessionConfigOption, AvailableCommand } from '@acp-components/core';

// Module-level stable empty defaults so Object.is comparisons work when session is absent
const EMPTY_MESSAGES: Message[] = [];
const EMPTY_PLAN: PlanEntry[] = [];
const EMPTY_TOOL_CALLS: ToolCallState[] = [];
const EMPTY_PERMISSIONS: PermissionRequest[] = [];
const EMPTY_CONFIG_OPTIONS: SessionConfigOption[] = [];
const EMPTY_COMMANDS: AvailableCommand[] = [];

// ---------------------------------------------------------------------------
// Fine-grained hooks — each subscribes to a SINGLE slice of session state.
// When e.g. `usage` updates, only `useSessionUsage` re-renders; ChatView
// (which uses `useSessionMessages` + `useSessionIsStreaming`) stays quiet.
//
// Every selector looks up the composite `SessionKey` (owner + raw transport
// id), never a bare raw id, so two agents that share a raw session id keep
// disjoint message/tool/permission/usage state.
// ---------------------------------------------------------------------------

export function useSessionMessages(sessionKey: SessionKey | null): Message[] {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return EMPTY_MESSAGES;
    return s.sessions.get(sessionKey)?.messages ?? EMPTY_MESSAGES;
  });
}

export function useSessionIsStreaming(sessionKey: SessionKey | null): boolean {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return false;
    return s.sessions.get(sessionKey)?.isStreaming ?? false;
  });
}

export function useSessionPlan(sessionKey: SessionKey | null): PlanEntry[] {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return EMPTY_PLAN;
    return s.sessions.get(sessionKey)?.plan ?? EMPTY_PLAN;
  });
}

export function useSessionAvailableCommands(sessionKey: SessionKey | null): AvailableCommand[] {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return EMPTY_COMMANDS;
    return s.sessions.get(sessionKey)?.availableCommands ?? EMPTY_COMMANDS;
  });
}

/**
 * Uses shallow equality because the selector converts Map → Array, which
 * produces a new array reference on every store change. Shallow comparison
 * prevents re-renders when only non-tool-call fields (e.g. messages) change.
 */
export function useSessionPendingToolCalls(sessionKey: SessionKey | null): ToolCallState[] {
  return useStore(
    sessionStore,
    useShallow((s) => {
      if (!sessionKey) return EMPTY_TOOL_CALLS;
      const data = s.sessions.get(sessionKey);
      if (!data) return EMPTY_TOOL_CALLS;
      return Array.from(data.pendingToolCalls.values());
    }),
  );
}

export function useSessionPendingPermissions(sessionKey: SessionKey | null): PermissionRequest[] {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return EMPTY_PERMISSIONS;
    return s.sessions.get(sessionKey)?.pendingPermissions ?? EMPTY_PERMISSIONS;
  });
}

export function useSessionConfigOptions(sessionKey: SessionKey | null): SessionConfigOption[] {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return EMPTY_CONFIG_OPTIONS;
    return s.sessions.get(sessionKey)?.configOptions ?? EMPTY_CONFIG_OPTIONS;
  });
}

export function useSessionUsage(sessionKey: SessionKey | null): UsageUpdate | null {
  return useStore(sessionStore, (s) => {
    if (!sessionKey) return null;
    return s.sessions.get(sessionKey)?.usage ?? null;
  });
}
