import { useMemo } from 'react';
import { useStore } from 'zustand/react';
import { agentNoticeStore } from '@acp-components/core';
import type { AgentNotice, SessionKey } from '@acp-components/core';

const DEFAULT_NOTICE_LIMIT = 3;
const EMPTY_NOTICES: AgentNotice[] = [];

/**
 * Recent agent notices for a session, keyed by composite {@link SessionKey} so
 * two agents sharing a raw transport id keep disjoint notice histories.
 */
export function useAgentNotices(sessionKey: SessionKey | null, limit = DEFAULT_NOTICE_LIMIT): AgentNotice[] {
  const notices = useStore(agentNoticeStore, (state) => {
    if (!sessionKey) return EMPTY_NOTICES;
    return state.noticesBySession.get(sessionKey) ?? EMPTY_NOTICES;
  });

  return useMemo(() => notices.slice(-limit), [notices, limit]);
}
