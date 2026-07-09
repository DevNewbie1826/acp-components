import { createStore } from 'zustand/vanilla';
import type { SessionId } from '@agentclientprotocol/sdk';
import { sessionKey } from '../identity';
import type { SessionKey } from '../identity';

export type AgentNoticeKind = 'notice' | 'phase' | 'subagent_steer' | 'unknown';

export interface AgentNotice {
  id: string;
  method: string;
  kind: AgentNoticeKind;
  /** Raw ACP session id from the originating notification; retained for fidelity. */
  sessionId?: SessionId;
  /** Owning agent id; retained for fidelity and used to key notices. */
  agentId?: string;
  level?: string;
  phase?: string;
  message?: unknown;
  params: Record<string, unknown>;
  timestamp: number;
}

interface AgentNoticeStoreState {
  // Indexed by composite SessionKey so two agents sharing a raw session id keep
  // disjoint notice histories. A notice missing either owner or raw id falls
  // back to the global bucket (no safe owner-exact key can be formed).
  noticesBySession: Map<SessionKey, AgentNotice[]>;
  globalNotices: AgentNotice[];
  addNotice: (notice: AgentNotice, agentId?: string) => void;
  clearSessionNotices: (key: SessionKey) => void;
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

  addNotice: (notice, agentId) =>
    set((s) => {
      const owner = agentId ?? notice.agentId;
      if (!notice.sessionId || !owner) {
        return { globalNotices: trimNotices([...s.globalNotices, notice]) };
      }
      const key = sessionKey(owner, notice.sessionId);
      const next = new Map(s.noticesBySession);
      const notices = next.get(key) ?? [];
      next.set(key, trimNotices([...notices, notice]));
      return { noticesBySession: next };
    }),

  clearSessionNotices: (key) =>
    set((s) => {
      if (!s.noticesBySession.has(key)) return s;
      const next = new Map(s.noticesBySession);
      next.delete(key);
      return { noticesBySession: next };
    }),

  clearAllNotices: () => ({ noticesBySession: new Map(), globalNotices: [] }),
}));
