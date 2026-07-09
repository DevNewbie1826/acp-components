import { createStore } from 'zustand/vanilla';
import type { SessionId } from '@agentclientprotocol/sdk';

export type AgentNoticeKind = 'notice' | 'phase' | 'subagent_steer' | 'unknown';

export interface AgentNotice {
  id: string;
  method: string;
  kind: AgentNoticeKind;
  sessionId?: SessionId;
  level?: string;
  phase?: string;
  message?: unknown;
  params: Record<string, unknown>;
  timestamp: number;
}

interface AgentNoticeStoreState {
  noticesBySession: Map<SessionId, AgentNotice[]>;
  globalNotices: AgentNotice[];
  addNotice: (notice: AgentNotice) => void;
  clearSessionNotices: (sessionId: SessionId) => void;
  clearAllNotices: () => void;
}

const MAX_NOTICES_PER_SCOPE = 30;

function trimNotices(notices: AgentNotice[]): AgentNotice[] {
  if (notices.length <= MAX_NOTICES_PER_SCOPE) return notices;
  return notices.slice(-MAX_NOTICES_PER_SCOPE);
}

export const agentNoticeStore = createStore<AgentNoticeStoreState>((set) => ({
  noticesBySession: new Map(),
  globalNotices: [],

  addNotice: (notice) =>
    set((s) => {
      if (!notice.sessionId) {
        return { globalNotices: trimNotices([...s.globalNotices, notice]) };
      }
      const next = new Map(s.noticesBySession);
      const notices = next.get(notice.sessionId) ?? [];
      next.set(notice.sessionId, trimNotices([...notices, notice]));
      return { noticesBySession: next };
    }),

  clearSessionNotices: (sessionId) =>
    set((s) => {
      if (!s.noticesBySession.has(sessionId)) return s;
      const next = new Map(s.noticesBySession);
      next.delete(sessionId);
      return { noticesBySession: next };
    }),

  clearAllNotices: () => ({ noticesBySession: new Map(), globalNotices: [] }),
}));
