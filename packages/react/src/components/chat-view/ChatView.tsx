import React, { useRef, useMemo, useState, useCallback, useEffect } from 'react';
import { Virtuoso, VirtuosoHandle } from 'react-virtuoso';
import { useSessionMessages, useSessionIsStreaming, useSessionPlan, useSessionAvailableCommands } from '../../hooks/useSession';
import { useAcpStore } from '../../hooks/useAcpStore';
import { useFileViewer } from '../../hooks/useFileViewer';
import { usePrompt } from '../../hooks/usePrompt';
import { useSessionActivity } from '../../hooks/useSessionActivity';
import type { SessionId, ContentBlock, PromptCapabilities } from '@acp-components/core';
import type { Message } from '@acp-components/core';
import { sessionStore } from '@acp-components/core';
import { MessageBubble } from './MessageBubble';
import { UserMessage } from './UserMessage';
import { ChatComposer } from './ChatComposer';
import { StreamingIndicator } from './StreamingIndicator';
import { PlanView } from './PlanView';
import { UsageBar, SessionStatusBar } from '../status-bar';
import { SessionConfigPanel } from '../session-config-panel';
import { useI18n } from '../../i18n';
import styles from './chat-view.module.scss';

export interface ChatViewProps {
  sessionId: SessionId | null;
  /**
   * Override the file-open handler. Defaults to the global `useFileViewer`
   * `openFile` action (drives the built-in FileViewer). Provide this to route
   * file navigation to a custom destination instead.
   */
  onNavigateFile?: (path: string, line?: number | null) => void;
}

interface Round {
  userMessage?: Message;
  agentMessages: Message[];
}

function groupMessagesIntoRounds(messages: Message[]): Round[] {
  const rounds: Round[] = [];
  let currentRound: Round | null = null;

  for (const msg of messages) {
    if (msg.role === 'user') {
      if (currentRound) {
        rounds.push(currentRound);
      }
      currentRound = { userMessage: msg, agentMessages: [] };
    } else {
      if (!currentRound) {
        currentRound = { agentMessages: [] };
      }
      currentRound.agentMessages.push(msg);
    }
  }

  if (currentRound && (currentRound.userMessage || currentRound.agentMessages.length > 0)) {
    rounds.push(currentRound);
  }

  return rounds;
}

/**
 * Incremental round grouping — avoids O(n) full recomputation on every chunk
 * during streaming. When only the last message changed (the common streaming
 * pattern from appendContent/appendThought fast-path), we patch just the last
 * round instead of rebuilding the entire rounds array.
 */
function useRounds(messages: Message[], sessionId: SessionId | null): Round[] {
  const prevMessagesRef = useRef<Message[]>([]);
  const roundsRef = useRef<Round[]>([]);
  const sessionRef = useRef(sessionId);

  return useMemo(() => {
    // Full reset when session changes — done inline (during render) instead of
    // in an effect, so the refs are correct before the first useMemo pass.
    if (sessionRef.current !== sessionId) {
      sessionRef.current = sessionId;
      prevMessagesRef.current = [];
      roundsRef.current = [];
    }

    const prev = prevMessagesRef.current;

    // Fast path: same-length array, only the last message changed (streaming)
    if (
      prev.length === messages.length &&
      messages.length > 0 &&
      roundsRef.current.length > 0
    ) {
      let onlyLastChanged = true;
      for (let i = 0; i < messages.length - 1; i++) {
        if (prev[i] !== messages[i]) {
          onlyLastChanged = false;
          break;
        }
      }

      if (onlyLastChanged) {
        const lastMsg = messages[messages.length - 1];
        const rounds = roundsRef.current;
        const lastIdx = rounds.length - 1;
        const lastRound = rounds[lastIdx];

        const updatedRound: Round = { ...lastRound };
        if (lastMsg.role === 'user') {
          updatedRound.userMessage = lastMsg;
        } else {
          const agentMsgs = lastRound.agentMessages;
          const agentLastIdx = agentMsgs.length - 1;
          if (agentLastIdx >= 0 && agentMsgs[agentLastIdx].id === lastMsg.id) {
            // Replace existing last agent message (streaming update)
            updatedRound.agentMessages = [
              ...agentMsgs.slice(0, agentLastIdx),
              lastMsg,
            ];
          } else {
            // Append new agent message (new message in the same round, e.g. tool_call)
            updatedRound.agentMessages = [...agentMsgs, lastMsg];
          }
        }

        const newRounds = [...rounds.slice(0, lastIdx), updatedRound];
        prevMessagesRef.current = messages;
        roundsRef.current = newRounds;
        return newRounds;
      }
    }

    // Slow path: full recomputation (structural change or initial render)
    const newRounds = groupMessagesIntoRounds(messages);
    prevMessagesRef.current = messages;
    roundsRef.current = newRounds;
    return newRounds;
  }, [messages, sessionId]);
}

const INITIAL_VISIBLE_HISTORY_ROUNDS = 30;
const HISTORY_ROUNDS_INCREMENT = 30;

export function ChatView({ sessionId, onNavigateFile }: ChatViewProps) {
  const messages = useSessionMessages(sessionId);
  const isStreaming = useSessionIsStreaming(sessionId);
  const plan = useSessionPlan(sessionId);
  const availableCommands = useSessionAvailableCommands(sessionId);
  const { activity } = useSessionActivity(sessionId);
  const isAgentBusy = activity === 'responding' ||
    activity === 'running_tool' ||
    activity === 'running_subagent' ||
    activity === 'waiting_permission' ||
    activity === 'loading' ||
    activity === 'recovering' ||
    activity === 'reconnecting';
  const { send, steer, cancel } = usePrompt(sessionId);
  const promptCapabilities = useAcpStore((s) => {
    if (!sessionId) return undefined;
    for (const [, ws] of s.workspaces) {
      const meta = ws.sessions.get(sessionId);
      if (meta) {
        const agent = s.agents.get(meta.agentId);
        return agent?.capabilities?.promptCapabilities;
      }
    }
    return undefined;
  }) as PromptCapabilities | undefined;
  const { openFile: openFileAction } = useFileViewer();
  // Host override takes precedence; otherwise route to the global file viewer.
  const navigateFile = onNavigateFile ?? openFileAction;
  const sessionTitle = useAcpStore((s) => {
    if (!sessionId) return null;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.title;
    }
    return null;
  });
  // Owning agent/session state for the active session, read as primitive
  // selectors so Zustand snapshots stay stable (no object allocation loops).
  const activeAgentExists = useAcpStore((s) => {
    if (!sessionId) return false;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return s.agents.has(meta.agentId);
    }
    return false;
  });
  const activeAgentStatus = useAcpStore<'disconnected' | 'connecting' | 'connected' | 'error'>((s) => {
    if (!sessionId) return 'disconnected';
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return s.agents.get(meta.agentId)?.status ?? 'disconnected';
    }
    return 'disconnected';
  });
  const activeSessionLoaded = useAcpStore((s) => {
    if (!sessionId) return false;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.loaded;
    }
    return false;
  });
  const activeSessionStatus = useAcpStore((s) => {
    if (!sessionId) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.status;
    }
    return undefined;
  });
  const activeSessionDisabledReason = useAcpStore((s) => {
    if (!sessionId) return undefined;
    for (const ws of s.workspaces.values()) {
      const meta = ws.sessions.get(sessionId);
      if (meta) return meta.disabledReason;
    }
    return undefined;
  });
  const sessionUnavailableReason = !sessionId
    ? null
    : !activeAgentExists
      ? 'Agent is not configured for this session.'
      : activeSessionStatus === 'expired' || activeSessionStatus === 'unavailable'
        ? activeSessionDisabledReason ?? 'Session is not available.'
        : activeAgentStatus === 'error'
          ? 'Agent connection error — retry after reconnect.'
          : !activeSessionLoaded
            ? 'Session not loaded — restoring from agent.'
            : null;
  const idleReconnectNotice = sessionId && activeAgentExists && activeSessionLoaded && activeAgentStatus === 'disconnected'
    ? 'Agent idle — it will reconnect when you send.'
    : null;
  const isSessionAvailable = !!sessionId && activeAgentExists && activeSessionLoaded && !sessionUnavailableReason;
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const scrollerElRef = useRef<HTMLElement | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [isAtTop, setIsAtTop] = useState(true);
  const { t } = useI18n();
  const [visibleHistoryRounds, setVisibleHistoryRounds] = useState(INITIAL_VISIBLE_HISTORY_ROUNDS);

  // Intent-based auto-scroll tracking: only stop following when the user
  // *explicitly* scrolls up (wheel/touch). Content growth alone never stops it.
  const userScrolledUpRef = useRef(false);

  // Debounce timer for showing the scroll-to-bottom button. During streaming,
  // content growth can transiently push us off the bottom (before followOutput
  // catches up); debouncing here keeps the button from flickering on/off every
  // chunk. Cancelled if we return to bottom within the window.
  const showBtnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [composerDrafts, setComposerDrafts] = useState<Record<string, string>>({});
  const composerValue = sessionId ? composerDrafts[sessionId] ?? '' : '';
  const [queuedPrompts, setQueuedPrompts] = useState<Record<string, ContentBlock[][]>>({});
  const [queueErrors, setQueueErrors] = useState<Record<string, string>>({});
  const queueSendInFlightRef = useRef(false);
  const queuedForSession = sessionId ? queuedPrompts[sessionId] ?? [] : [];
  const setComposerValue = useCallback(
    (value: string) => {
      if (!sessionId) return;
      setComposerDrafts((drafts) => ({ ...drafts, [sessionId]: value }));
    },
    [sessionId],
  );

  const rounds = useRounds(messages, sessionId);
  const hiddenHistoryRounds = Math.max(0, rounds.length - visibleHistoryRounds);
  const renderedRounds = hiddenHistoryRounds > 0 ? rounds.slice(-visibleHistoryRounds) : rounds;
  const showLoadOlderHistory = hiddenHistoryRounds > 0 && isAtTop;

  // Stable ref for rounds.length so itemContent callback doesn't invalidate
  // when a new round starts (avoids Virtuoso re-rendering all visible items).
  const roundsLengthRef = useRef(renderedRounds.length);
  roundsLengthRef.current = renderedRounds.length;


  const handleComposerSend = useCallback(
    async (blocks: ContentBlock[]) => {
      if (!sessionId) return;
      // Clear the composer text ONLY after the send resolves. On failure we
      // let the rejection propagate so ChatComposer also keeps its attachments
      // — the full payload stays visible for an exact retry.
      await send(blocks);
      setComposerValue('');
    },
    [sessionId, send],
  );

  // Coordinate composer text resurrection with core delivery state. When a
  // send rejects, core has already marked the last user message's `delivery`
  // (synchronously, before throwing). We read the live store here — not the
  // reactive hook value — so the predicate reflects the post-failure state at
  // the moment the composer's catch runs. A prompt that reached a valid session
  // but whose turn errored mid-stream is NOT undelivered, so the composer must
  // leave its text cleared instead of resurrecting (and duplicating) it.
  const isUndeliveredError = useCallback(
    (_err: unknown): boolean => {
      if (!sessionId) return true;
      const msgs = sessionStore.getState().sessions.get(sessionId)?.messages;
      if (!msgs) return true;
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const m = msgs[i];
        if (m.role === 'user') return m.delivery === 'failed';
      }
      // No user message was ever recorded for this prompt → never delivered.
      return true;
    },
    [sessionId],
  );

  const handleComposerQueue = useCallback(
    async (blocks: ContentBlock[]) => {
      if (!sessionId) return;
      setQueueErrors((errors) => {
        const next = { ...errors };
        delete next[sessionId];
        return next;
      });
      setQueuedPrompts((queues) => ({
        ...queues,
        [sessionId]: [...(queues[sessionId] ?? []), blocks],
      }));
    },
    [sessionId],
  );

  const handleComposerSteer = useCallback(
    async (blocks: ContentBlock[]) => {
      if (!sessionId) return;
      await steer(blocks);
    },
    [sessionId, steer],
  );

  useEffect(() => {
    if (
      !sessionId ||
      isAgentBusy ||
      !isSessionAvailable ||
      queueSendInFlightRef.current ||
      queueErrors[sessionId] ||
      queuedForSession.length === 0
    ) {
      return;
    }

    const next = queuedForSession[0];
    queueSendInFlightRef.current = true;
    setQueuedPrompts((queues) => {
      const current = queues[sessionId] ?? [];
      return { ...queues, [sessionId]: current.slice(1) };
    });

    void send(next)
      .catch((err) => {
        console.error('Failed to send queued prompt:', err);
        setQueuedPrompts((queues) => ({
          ...queues,
          [sessionId]: [next, ...(queues[sessionId] ?? [])],
        }));
        setQueueErrors((errors) => ({
          ...errors,
          [sessionId]: 'Queued prompt failed to send — retry after reconnect.',
        }));
      })
      .finally(() => {
        queueSendInFlightRef.current = false;
      });
  }, [sessionId, isAgentBusy, isSessionAvailable, queueErrors, queuedForSession, send]);

  const handleComposerCancel = useCallback(() => {
    void cancel();
  }, [cancel]);

  // Listen for user-initiated scroll events (wheel / touch) to detect when
  // the user explicitly scrolls up — only then do we stop auto-following.
  useEffect(() => {
    const scroller = scrollerElRef.current;
    if (!scroller) return;

    let touchStartY = 0;

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        userScrolledUpRef.current = true;
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      touchStartY = e.touches[0]?.clientY ?? 0;
    };

    const handleTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchStartY;
      const deltaY = touchStartY - y;
      if (deltaY < -5) {
        // finger moved downward → scrolling up in content
        userScrolledUpRef.current = true;
      }
    };

    const handleScroll = () => {
      setIsAtTop(scroller.scrollTop <= 4);
    };

    scroller.addEventListener('wheel', handleWheel, { passive: true });
    scroller.addEventListener('touchstart', handleTouchStart, { passive: true });
    scroller.addEventListener('touchmove', handleTouchMove, { passive: true });
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => {
      scroller.removeEventListener('wheel', handleWheel);
      scroller.removeEventListener('touchstart', handleTouchStart);
      scroller.removeEventListener('touchmove', handleTouchMove);
      scroller.removeEventListener('scroll', handleScroll);
    };
  }, [sessionId]);

  // When switching sessions, reset scroll intent.
  useEffect(() => {
    userScrolledUpRef.current = false;
    setVisibleHistoryRounds(INITIAL_VISIBLE_HISTORY_ROUNDS);
  }, [sessionId]);

  // Clean up the debounce timer on unmount.
  useEffect(() => {
    return () => {
      if (showBtnTimerRef.current) {
        clearTimeout(showBtnTimerRef.current);
        showBtnTimerRef.current = null;
      }
    };
  }, []);

  const handleAtBottomStateChange = useCallback((atBottom: boolean) => {
    if (atBottom) {
      // Back at bottom — cancel any pending button-show and hide immediately.
      if (showBtnTimerRef.current) {
        clearTimeout(showBtnTimerRef.current);
        showBtnTimerRef.current = null;
      }
      setIsAtBottom(true);
      userScrolledUpRef.current = false;
      return;
    }

    if (userScrolledUpRef.current) {
      // User explicitly scrolled up — show the button immediately, no debounce.
      if (showBtnTimerRef.current) {
        clearTimeout(showBtnTimerRef.current);
        showBtnTimerRef.current = null;
      }
      setIsAtBottom(false);
      return;
    }

    // Content grew and we fell off the bottom before followOutput caught up —
    // scroll the native scroller element directly to catch up. Unlike
    // Virtuoso's scrollToIndex (which computes its target from the item-size
    // tree that lags behind the real DOM mid-stream), scrollHeight stays
    // accurate while the last message is still growing.
    const el = scrollerElRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
    }

    // Debounce the button-show so transient off-bottom states during streaming
    // (between chunks / mid-follow-animation) don't flicker the button. Only
    // show if we stay off-bottom for the full window.
    if (showBtnTimerRef.current) clearTimeout(showBtnTimerRef.current);
    showBtnTimerRef.current = setTimeout(() => {
      showBtnTimerRef.current = null;
      setIsAtBottom(false);
    }, 200);
  }, []);

  const handleScrollToBottom = useCallback(() => {
    userScrolledUpRef.current = false;
    virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: isStreaming ? 'auto' : 'smooth' });
  }, [isStreaming]);

  const handleLoadOlderHistory = useCallback(() => {
    setVisibleHistoryRounds((count) => Math.min(rounds.length, count + HISTORY_ROUNDS_INCREMENT));
  }, [rounds.length]);


  const followOutput = useCallback(
    (_isAtBottom: boolean) => {
      return isStreaming ? 'smooth' : 'auto';
    },
    [isStreaming],
  );

  const computeItemKey = useCallback(
    (_index: number, round: Round) => {
      const key = round.userMessage?.id ?? round.agentMessages[0]?.id;
      return key ?? `round-${_index}`;
    },
    [],
  );

  const itemContent = useCallback(
    (_index: number, round: Round) => {
      const isLastRound = _index === roundsLengthRef.current - 1;
      // The visible spinner + per-message streaming state track `isAgentBusy`,
      // not just the raw streaming flag, so long-running work stays visibly
      // active while core reports running/recovering/reconnecting/tool/
      // permission — never collapsing to a false idle mid-turn.
      const lastRoundBusy = isLastRound && isAgentBusy;
      return (
        <div className={styles.acpVirtuosoItem}>
          <div className={styles.acpRound}>
            {round.userMessage && (
              <UserMessage message={round.userMessage} />
            )}
            {round.agentMessages.length > 0 && (
              <MessageBubble
                sessionId={sessionId}
                messages={round.agentMessages}
                isStreaming={lastRoundBusy}
                onNavigateFile={navigateFile}
              />
            )}
            {lastRoundBusy && <StreamingIndicator />}
          </div>
        </div>
      );
    },
    [sessionId, isAgentBusy, navigateFile],
  );

  if (!sessionId) {
    return (
      <div className={styles.acpChatView}>
        <div className={styles.acpChatEmpty}>
          {t('chat.emptyState')}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.acpChatView}>
      <div className={styles.acpChatHeader}>
        <span className={styles.acpChatHeaderTitle}>{sessionTitle || t('chat.title')}</span>
      </div>
      <div className={styles.acpMessageListWrapper}>
        {showLoadOlderHistory && (
          <div className={styles.acpLoadOlderHistory}>
            <button
              className={styles.acpLoadOlderHistoryButton}
              type="button"
              aria-label="Load older conversation"
              title={`${hiddenHistoryRounds} older messages hidden`}
              onClick={handleLoadOlderHistory}
            >
              Load {Math.min(HISTORY_ROUNDS_INCREMENT, hiddenHistoryRounds)} older messages
            </button>
          </div>
        )}
        <Virtuoso
          key={sessionId} // reset virtuoso state when sessionId changes
          ref={virtuosoRef}
          scrollerRef={(el) => { scrollerElRef.current = el as HTMLElement | null; }}
          className={styles.acpMessageList}
          data={renderedRounds}
          computeItemKey={computeItemKey}
          itemContent={itemContent}
          followOutput={followOutput}
          atBottomStateChange={handleAtBottomStateChange}
          initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
        />
        {!isAtBottom && (
          <button
            className={styles.acpScrollToBottom}
            onClick={handleScrollToBottom}
            aria-label={t('chat.scrollToBottom')}
            type="button"
          >
            <span className={styles.acpScrollToBottomArrow} />
          </button>
        )}
      </div>
      <div className={styles.acpChatBottom}>
        <SessionStatusBar sessionId={sessionId} />
        {plan.some((e) => e.status !== 'completed') && (
          <PlanView entries={plan} isStreaming={isStreaming} />
        )}
        {/* Visible expired / recovery / unavailable state. A stale session
            (agent gone, or metadata-only entry not yet restored) is surfaced
            explicitly instead of silently behaving like a normal loaded one.
            Idle disconnects are informational only: send can lazily reconnect. */}
        {sessionId && (sessionUnavailableReason || idleReconnectNotice) && (
          <div
            className={styles.acpChatRecoveryBanner}
            role="status"
            aria-live="polite"
          >
            {sessionUnavailableReason ?? idleReconnectNotice}
          </div>
        )}
        {sessionId && queuedForSession.length > 0 && (
          <div
            className={styles.acpChatRecoveryBanner}
            role="status"
            aria-live="polite"
          >
            {queueErrors[sessionId] ?? t('chat.queueStatus').replace('{count}', String(queuedForSession.length))}
          </div>
        )}
        <ChatComposer
          key={sessionId ?? 'no-session'}
          value={composerValue}
          onChange={setComposerValue}
          onSend={handleComposerSend}
          onQueue={handleComposerQueue}
          onSteer={handleComposerSteer}
          onCancel={handleComposerCancel}
          isStreaming={isAgentBusy}
          disabled={!sessionId}
          sendDisabledReason={sessionId && !isSessionAvailable ? sessionUnavailableReason ?? undefined : undefined}
          promptCapabilities={promptCapabilities}
          availableCommands={availableCommands}
          isUndeliveredError={isUndeliveredError}
        />
        <div className={styles.acpChatFooter}>
          <SessionConfigPanel sessionId={sessionId} />
          <UsageBar sessionId={sessionId} />
        </div>
      </div>
    </div>
  );
}
