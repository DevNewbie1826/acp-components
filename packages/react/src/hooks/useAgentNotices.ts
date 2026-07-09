import { useMemo } from 'react';
import { useStore } from 'zustand/react';
import { agentNoticeStore } from '@acp-components/core';
import type { AgentNotice, SessionId } from '@acp-components/core';

const DEFAULT_NOTICE_LIMIT = 3;
const EMPTY_NOTICES: AgentNotice[] = [];

export function useAgentNotices(sessionId: SessionId | null, limit = DEFAULT_NOTICE_LIMIT): AgentNotice[] {
  const notices = useStore(agentNoticeStore, (state) => {
    if (!sessionId) return EMPTY_NOTICES;
    return state.noticesBySession.get(sessionId) ?? EMPTY_NOTICES;
  });

  return useMemo(() => notices.slice(-limit), [notices, limit]);
}
