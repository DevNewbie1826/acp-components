import { createStore } from 'zustand/vanilla';
import type { Message, ToolCallState, PermissionRequest } from '../types';
import type { ContentBlock, StopReason, PlanEntry, UsageUpdate, SessionConfigOption, AvailableCommand } from '@agentclientprotocol/sdk';
import { generateId } from '../utils/id';
import type { SessionKey } from '../identity';

interface SessionData {
  messages: Message[];
  isStreaming: boolean;
  pendingToolCalls: Map<string, ToolCallState>;
  pendingPermissions: PermissionRequest[];
  plan: PlanEntry[];
  usage: UsageUpdate | null;
  configOptions: SessionConfigOption[];
  availableCommands: AvailableCommand[];
}

interface SessionStoreState {
  // Keyed by composite SessionKey, NOT raw transport sessionId, so two agents
  // sharing a raw session id never clobber each other's message history.
  sessions: Map<SessionKey, SessionData>;

  ensureSession: (key: SessionKey) => void;
  removeSession: (key: SessionKey) => void;
  resetSession: (key: SessionKey) => void;

  addMessage: (key: SessionKey, msg: Message) => void;
  updateMessage: (key: SessionKey, id: string, update: Partial<Message>) => void;
  appendContent: (key: SessionKey, messageId: string, role: Message['role'], block: ContentBlock, timestampMs?: number) => void;
  appendThought: (key: SessionKey, messageId: string, role: Message['role'], block: ContentBlock, timestampMs?: number) => void;
  setIsStreaming: (key: SessionKey, v: boolean) => void;
  setStopReason: (key: SessionKey, r: StopReason) => void;
  upsertToolCall: (key: SessionKey, tc: ToolCallState, timestampMs?: number) => void;
  updateToolCall: (key: SessionKey, id: string, update: Partial<ToolCallState>) => void;
  completeActiveToolCalls: (key: SessionKey) => void;
  failActiveToolCalls: (key: SessionKey, rawOutput?: string) => void;
  addPermissionRequest: (key: SessionKey, req: PermissionRequest) => void;
  removePermissionRequest: (key: SessionKey, requestId?: string) => void;
  setPlan: (key: SessionKey, entries: PlanEntry[], timestampMs?: number) => void;
  setUsage: (key: SessionKey, usage: UsageUpdate) => void;
  setConfigOptions: (key: SessionKey, configOptions: SessionConfigOption[]) => void;
  setAvailableCommands: (key: SessionKey, commands: AvailableCommand[]) => void;
  setPartExpanded: (key: SessionKey, messageId: string, partIndex: number, expanded: boolean) => void;
  setToolCallExpanded: (key: SessionKey, toolCallId: string, expanded: boolean) => void;
}

function createSessionData(): SessionData {
  return {
    messages: [],
    isStreaming: false,
    pendingToolCalls: new Map(),
    pendingPermissions: [],
    plan: [],
    usage: null,
    configOptions: [],
    availableCommands: [],
  };
}

// --- Message update helpers (avoid O(n) message scans during streaming) ---

function appendContentBlockToMessage(m: Message, block: ContentBlock): Message {
  const parts = m.parts;
  const last = parts[parts.length - 1];
  if (last?.type === 'content') {
    const blocks = last.content;
    if (blocks.length > 0) {
      const lastBlock = blocks[blocks.length - 1];
      if (lastBlock.type === 'text' && block.type === 'text') {
        const hasAnnotations = 'annotations' in block && block.annotations != null;
        if (!hasAnnotations) {
          return {
            ...m,
            parts: [
              ...parts.slice(0, -1),
              { ...last, content: [...blocks.slice(0, -1), { ...lastBlock, text: lastBlock.text + block.text }] },
            ],
          };
        }
      }
    }
    return {
      ...m,
      parts: [...parts.slice(0, -1), { ...last, content: [...blocks, block] }],
    };
  }
  return { ...m, parts: [...parts, { type: 'content', content: [block] }] };
}

function appendThoughtBlockToMessage(m: Message, block: ContentBlock): Message {
  const parts = m.parts;
  const last = parts[parts.length - 1];
  if (last?.type === 'thought') {
    const blocks = last.thought;
    if (blocks.length > 0) {
      const lastBlock = blocks[blocks.length - 1];
      if (lastBlock.type === 'text' && block.type === 'text') {
        const hasAnnotations = 'annotations' in block && block.annotations != null;
        if (!hasAnnotations) {
          return {
            ...m,
            parts: [
              ...parts.slice(0, -1),
              { ...last, thought: [...blocks.slice(0, -1), { ...lastBlock, text: lastBlock.text + block.text }] },
            ],
          };
        }
      }
    }
    return {
      ...m,
      parts: [...parts.slice(0, -1), { ...last, thought: [...blocks, block] }],
    };
  }
  return { ...m, parts: [...parts, { type: 'thought', thought: [block] }] };
}

export const sessionStore = createStore<SessionStoreState>((set) => ({
  sessions: new Map(),

  ensureSession: (key) =>
    set((s) => {
      if (s.sessions.has(key)) return s;
      const next = new Map(s.sessions);
      next.set(key, createSessionData());
      return { sessions: next };
    }),

  removeSession: (key) =>
    set((s) => {
      const next = new Map(s.sessions);
      next.delete(key);
      return { sessions: next };
    }),

  resetSession: (key) =>
    set((s) => {
      const next = new Map(s.sessions);
      next.set(key, createSessionData());
      return { sessions: next };
    }),

  addMessage: (key, msg) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, { ...data, messages: [...data.messages, msg] });
      return { sessions: next };
    }),

  updateMessage: (key, id, update) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, {
        ...data,
        messages: data.messages.map((m) => (m.id === id ? { ...m, ...update } : m)),
      });
      return { sessions: next };
    }),

  appendContent: (key, messageId, role, block, timestampMs) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const msgs = data.messages;
      const lastIdx = msgs.length - 1;

      let messages: Message[];

      // Fast path: last message matches (common streaming case, O(1))
      if (lastIdx >= 0 && msgs[lastIdx].id === messageId) {
        const updated = appendContentBlockToMessage(msgs[lastIdx], block);
        messages = [...msgs.slice(0, lastIdx), updated];
      } else {
        // Slow path: find the target message (for edge cases, O(n) but rare)
        const idx = msgs.findIndex((m) => m.id === messageId);
        if (idx >= 0) {
          const updated = appendContentBlockToMessage(msgs[idx], block);
          messages = [...msgs.slice(0, idx), updated, ...msgs.slice(idx + 1)];
        } else {
          const newMsg: Message = {
            id: messageId,
            role,
            parts: [{ type: 'content', content: [block] }],
            // Canonical GJC timestamp (_meta.gjcTimestampMs) when present;
            // Date.now() fallback for non-GJC agents. See gjcTimestampMsFromMeta.
            timestamp: timestampMs ?? Date.now(),
          };
          messages = [...msgs, newMsg];
        }
      }

      const next = new Map(s.sessions);
      next.set(key, { ...data, messages });
      return { sessions: next };
    }),

  appendThought: (key, messageId, role, block, timestampMs) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const msgs = data.messages;
      const lastIdx = msgs.length - 1;

      let messages: Message[];

      // Fast path: last message matches (common streaming case, O(1))
      if (lastIdx >= 0 && msgs[lastIdx].id === messageId) {
        const updated = appendThoughtBlockToMessage(msgs[lastIdx], block);
        messages = [...msgs.slice(0, lastIdx), updated];
      } else {
        // Slow path: find the target message (for edge cases, O(n) but rare)
        const idx = msgs.findIndex((m) => m.id === messageId);
        if (idx >= 0) {
          const updated = appendThoughtBlockToMessage(msgs[idx], block);
          messages = [...msgs.slice(0, idx), updated, ...msgs.slice(idx + 1)];
        } else {
          const newMsg: Message = {
            id: messageId,
            role,
            parts: [{ type: 'thought', thought: [block] }],
            // Canonical GJC timestamp (_meta.gjcTimestampMs) when present;
            // Date.now() fallback for non-GJC agents. See gjcTimestampMsFromMeta.
            timestamp: timestampMs ?? Date.now(),
          };
          messages = [...msgs, newMsg];
        }
      }

      const next = new Map(s.sessions);
      next.set(key, { ...data, messages });
      return { sessions: next };
    }),

  setIsStreaming: (key, v) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, { ...data, isStreaming: v });
      return { sessions: next };
    }),

  setStopReason: (key, r) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data || data.messages.length === 0) return s;
      const next = new Map(s.sessions);
      const messages = [...data.messages];
      const lastIdx = messages.length - 1;
      messages[lastIdx] = { ...messages[lastIdx], stopReason: r };
      next.set(key, { ...data, messages });
      return { sessions: next };
    }),

  upsertToolCall: (key, tc, timestampMs) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      const toolCalls = new Map(data.pendingToolCalls);
      const existing = toolCalls.get(tc.toolCallId);
      // Preserve UI-only expanded state (agent never sends it)
      toolCalls.set(tc.toolCallId, existing ? { ...existing, ...tc, expanded: existing.expanded } : tc);

      const lastMsg = data.messages[data.messages.length - 1];
      let messages: Message[];

      if (lastMsg && lastMsg.role === 'agent') {
        const parts = lastMsg.parts;
        const last = parts[parts.length - 1];
        if (last?.type === 'tool_calls') {
          const tcs = last.toolCalls;
          const idx = tcs.findIndex((t) => t.toolCallId === tc.toolCallId);
          if (idx >= 0) {
            const updatedTcs = [...tcs];
            // Preserve UI-only expanded state (agent never sends it)
            updatedTcs[idx] = { ...updatedTcs[idx], ...tc, expanded: updatedTcs[idx].expanded };
            messages = [
              ...data.messages.slice(0, -1),
              { ...lastMsg, parts: [...parts.slice(0, -1), { ...last, toolCalls: updatedTcs }] },
            ];
          } else {
            messages = [
              ...data.messages.slice(0, -1),
              { ...lastMsg, parts: [...parts.slice(0, -1), { ...last, toolCalls: [...tcs, tc] }] },
            ];
          }
        } else {
          messages = [
            ...data.messages.slice(0, -1),
            { ...lastMsg, parts: [...parts, { type: 'tool_calls' as const, toolCalls: [tc] }] },
          ];
        }
      } else {
        messages = [
          ...data.messages,
          {
            id: generateId('msg'),
            role: 'agent',
            parts: [{ type: 'tool_calls' as const, toolCalls: [tc] }],
            timestamp: timestampMs ?? Date.now(),
          },
        ];
      }

      next.set(key, { ...data, pendingToolCalls: toolCalls, messages });
      return { sessions: next };
    }),

  updateToolCall: (key, id, update) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const existing = data.pendingToolCalls.get(id);
      if (!existing) return s;
      const toolCalls = new Map(data.pendingToolCalls);

      const updated = {
        ...existing,
        ...update,
        content: 'content' in update ? (update.content ?? []) : existing.content,
        locations: 'locations' in update ? (update.locations ?? []) : existing.locations,
        expanded: existing.expanded,
      };
      toolCalls.set(id, updated);

      // Also update tool call on the attached message
      const messages = data.messages.map((m) => {
        const tcPartIdx = m.parts.findIndex((p) => p.type === 'tool_calls' && p.toolCalls.some((t) => t.toolCallId === id));
        if (tcPartIdx >= 0) {
          const part = m.parts[tcPartIdx];
          if (part.type === 'tool_calls') {
            const updatedParts = [...m.parts];
            updatedParts[tcPartIdx] = {
              ...part,
              toolCalls: part.toolCalls.map((t) => (t.toolCallId === id ? updated : t)),
            };
            return { ...m, parts: updatedParts };
          }
        }
        return m;
      });

      const next = new Map(s.sessions);
      next.set(key, { ...data, pendingToolCalls: toolCalls, messages });
      return { sessions: next };
    }),

  addPermissionRequest: (key, req) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, {
        ...data,
        pendingPermissions: [...data.pendingPermissions, req],
      });
      return { sessions: next };
    }),

  removePermissionRequest: (key, requestId) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, {
        ...data,
        pendingPermissions: data.pendingPermissions.filter((r) => r.id !== requestId),
      });
      return { sessions: next };
    }),

  setPlan: (key, entries, timestampMs) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const messages = [
        ...data.messages,
        {
          id: generateId('plan'),
          role: 'agent' as const,
          parts: [{ type: 'plan' as const, plan: entries }],
          timestamp: timestampMs ?? Date.now(),
        },
      ];
      const next = new Map(s.sessions);
      next.set(key, { ...data, plan: entries, messages });
      return { sessions: next };
    }),

  setUsage: (key, usage) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, { ...data, usage });
      return { sessions: next };
    }),

  setConfigOptions: (key, configOptions) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, { ...data, configOptions });
      return { sessions: next };
    }),

  setAvailableCommands: (key, commands) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const next = new Map(s.sessions);
      next.set(key, { ...data, availableCommands: commands });
      return { sessions: next };
    }),

  setPartExpanded: (key, messageId, partIndex, expanded) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;
      const messages = data.messages.map((m) => {
        if (m.id !== messageId) return m;
        const part = m.parts[partIndex];
        if (!part || part.type !== 'thought') return m;
        const updatedPart = { ...part, expanded };
        const parts = [...m.parts];
        parts[partIndex] = updatedPart;
        return { ...m, parts };
      });
      const next = new Map(s.sessions);
      next.set(key, { ...data, messages });
      return { sessions: next };
    }),

  completeActiveToolCalls: (key) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;

      let changed = false;
      const completeIfActive = (tc: ToolCallState): ToolCallState => {
        if (tc.status !== 'pending' && tc.status !== 'in_progress') return tc;
        changed = true;
        return { ...tc, status: 'completed' };
      };

      const pendingToolCalls = new Map<string, ToolCallState>();
      for (const [id, tc] of data.pendingToolCalls) {
        pendingToolCalls.set(id, completeIfActive(tc));
      }

      const messages = data.messages.map((m) => {
        let messageChanged = false;
        const parts = m.parts.map((p) => {
          if (p.type !== 'tool_calls') return p;
          const toolCalls = p.toolCalls.map((tc) => {
            const updated = completeIfActive(tc);
            if (updated !== tc) messageChanged = true;
            return updated;
          });
          return messageChanged ? { ...p, toolCalls } : p;
        });
        return messageChanged ? { ...m, parts } : m;
      });

      if (!changed) return s;

      const next = new Map(s.sessions);
      next.set(key, { ...data, pendingToolCalls, messages });
      return { sessions: next };
    }),
  failActiveToolCalls: (key, rawOutput = 'Tool status is unknown after session replay; the agent did not report this session as still running.') =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;

      let changed = false;
      const failIfActive = (tc: ToolCallState): ToolCallState => {
        if (tc.status !== 'pending' && tc.status !== 'in_progress') return tc;
        changed = true;
        return { ...tc, status: 'failed', rawOutput };
      };

      const pendingToolCalls = new Map<string, ToolCallState>();
      for (const [id, tc] of data.pendingToolCalls) {
        pendingToolCalls.set(id, failIfActive(tc));
      }

      const messages = data.messages.map((m) => {
        let messageChanged = false;
        const parts = m.parts.map((p) => {
          if (p.type !== 'tool_calls') return p;
          const toolCalls = p.toolCalls.map((tc) => {
            const updated = failIfActive(tc);
            if (updated !== tc) messageChanged = true;
            return updated;
          });
          return messageChanged ? { ...p, toolCalls } : p;
        });
        return messageChanged ? { ...m, parts } : m;
      });

      if (!changed) return s;

      const next = new Map(s.sessions);
      next.set(key, { ...data, pendingToolCalls, messages });
      return { sessions: next };
    }),
  setToolCallExpanded: (key, toolCallId, expanded) =>
    set((s) => {
      const data = s.sessions.get(key);
      if (!data) return s;

      // Update in pendingToolCalls
      const existing = data.pendingToolCalls.get(toolCallId);
      const pendingToolCalls = new Map(data.pendingToolCalls);
      if (existing) {
        pendingToolCalls.set(toolCallId, { ...existing, expanded });
      }

      // Update in messages (tool calls are embedded in tool_calls parts)
      const messages = data.messages.map((m) => {
        const tcPartIdx = m.parts.findIndex(
          (p) => p.type === 'tool_calls' && p.toolCalls.some((t) => t.toolCallId === toolCallId),
        );
        if (tcPartIdx < 0) return m;
        const part = m.parts[tcPartIdx];
        if (part.type !== 'tool_calls') return m;
        const updatedParts = [...m.parts];
        updatedParts[tcPartIdx] = {
          ...part,
          toolCalls: part.toolCalls.map((t) =>
            t.toolCallId === toolCallId ? { ...t, expanded } : t,
          ),
        };
        return { ...m, parts: updatedParts };
      });

      const next = new Map(s.sessions);
      next.set(key, { ...data, pendingToolCalls, messages });
      return { sessions: next };
    }),
}));
