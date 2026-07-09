import React from 'react';
import { useI18n } from '../../i18n';
import { useSessionActivity } from '../../hooks/useSessionActivity';
import type { AgentNotice, SessionKey, SessionActivity } from '@acp-components/core';
import { useAgentNotices } from '../../hooks/useAgentNotices';
import styles from './session-status-bar.module.scss';

export interface SessionStatusBarProps {
  sessionKey: SessionKey | null;
}

/**
 * Maps a derived activity to a visual indicator treatment. Spinner states
 * (active progress) animate; warn/error states use a steady colored dot.
 */
const INDICATOR: Record<SessionActivity, { dot: string; spinner: boolean }> = {
  idle: { dot: styles.acpSessionStatusBarDotIdle, spinner: false },
  responding: { dot: styles.acpSessionStatusBarDotActive, spinner: true },
  running_tool: { dot: styles.acpSessionStatusBarDotActive, spinner: true },
  running_subagent: { dot: styles.acpSessionStatusBarDotActive, spinner: true },
  waiting_permission: { dot: styles.acpSessionStatusBarDotWarn, spinner: false },
  loading: { dot: styles.acpSessionStatusBarDotWarn, spinner: true },
  recovering: { dot: styles.acpSessionStatusBarDotWarn, spinner: true },
  unverified: { dot: styles.acpSessionStatusBarDotIdle, spinner: false },
  expired: { dot: styles.acpSessionStatusBarDotError, spinner: false },
  unavailable: { dot: styles.acpSessionStatusBarDotError, spinner: false },
  disconnected: { dot: styles.acpSessionStatusBarDotIdle, spinner: false },
  reconnecting: { dot: styles.acpSessionStatusBarDotWarn, spinner: true },
  failed: { dot: styles.acpSessionStatusBarDotError, spinner: false },
};

function noticeText(notice: AgentNotice, t: ReturnType<typeof useI18n>['t']): string {
  if (notice.kind === 'phase' && notice.phase) return notice.phase;
  if (notice.kind === 'unknown') {
    const type = typeof notice.params.type === 'string' ? notice.params.type : notice.method;
    return type;
  }
  if (typeof notice.message === 'string') return notice.message;
  if (notice.kind === 'subagent_steer') return t('statusBar.subagentSteerText');
  if (notice.message != null) return JSON.stringify(notice.message);
  return notice.method;
}

function noticeLabel(notice: AgentNotice, t: ReturnType<typeof useI18n>['t']): string {
  if (notice.kind === 'notice') return t('statusBar.noticeBadge');
  if (notice.kind === 'phase') return t('statusBar.phaseBadge');
  if (notice.kind === 'subagent_steer') return t('statusBar.subagentNoticeBadge');
  return t('statusBar.unknownNoticeBadge');
}

/**
 * Visible current-session status panel. Renders the derived activity label and,
 * when applicable, a concise tool / subagent / permission detail. Subagent
 * detection uses `sourceToolName` via the activity hook — never title parsing.
 *
 * Kept complementary to the ChatView recovery banner: this surface shows the
 * activity *label + progress detail*, while the banner continues to carry the
 * hard unavailability / idle-reconnect *reason*. Both derive from the same
 * underlying state, so they never contradict.
 */
export function SessionStatusBar({ sessionKey }: SessionStatusBarProps) {
  const { t } = useI18n();
  const {
    activity,
    busyReason,
    disabledReason,
  } = useSessionActivity(sessionKey);
  const notices = useAgentNotices(sessionKey, 2);

  if (!sessionKey) return null;

  const indicator = INDICATOR[activity];
  const label = t(`activity.state.${activity}`);
  // The tooltip prefers the specific disabled reason, else the generic title.
  const title = disabledReason ?? t(`activity.title.${activity}`);

  return (
    <div
      className={styles.acpSessionStatusBar}
      role="status"
      aria-live="polite"
      aria-label={t('statusBar.ariaLabel')}
      title={title}
      data-activity={activity}
    >
      <span className={styles.acpSessionStatusBarIndicator}>
        <span className={`${styles.acpSessionStatusBarDot} ${indicator.dot}`} />
        {indicator.spinner && <span className={styles.acpSessionStatusBarSpinner} />}
      </span>
      <span className={styles.acpSessionStatusBarLabel}>{label}</span>
      {activity === 'running_subagent' && (
        <span className={styles.acpSessionStatusBarBadge}>
          {t('statusBar.subagentBadge')}
        </span>
      )}
      {busyReason && (
        <span className={styles.acpSessionStatusBarDetail} title={busyReason}>
          {busyReason}
        </span>
      )}
      {notices.length > 0 && (
        <span className={styles.acpSessionStatusBarNotices} aria-label={t('statusBar.noticeAriaLabel')}>
          {notices.map((notice) => (
            <span
              key={notice.id}
              className={styles.acpSessionStatusBarNotice}
              title={JSON.stringify(notice.params)}
              data-notice-kind={notice.kind}
            >
              <span className={styles.acpSessionStatusBarNoticeKind}>{noticeLabel(notice, t)}</span>
              <span className={styles.acpSessionStatusBarNoticeText}>{noticeText(notice, t)}</span>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}
