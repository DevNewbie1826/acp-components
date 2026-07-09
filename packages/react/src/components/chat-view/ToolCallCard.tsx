import React from 'react';
import {
  FileTextOutlined,
  EditOutlined,
  DeleteOutlined,
  InboxOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  BulbOutlined,
  GlobalOutlined,
  SyncOutlined,
  ToolOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { isSubagentToolName } from '@acp-components/core';
import type { ToolCallState, SessionId, ToolCallLocation } from '@acp-components/core';
import { useI18n } from '../../i18n';
import { DiffView } from '../diff-view';
import styles from './tool-call.module.scss';

export interface ToolCallCardProps {
  sessionId: SessionId | null;
  toolCall: ToolCallState;
  onNavigate?: (path: string, line?: number | null) => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}

const statusClass: Record<string, string> = {
  pending: styles.acpToolCallStatusPending,
  in_progress: styles.acpToolCallStatusInProgress,
  completed: styles.acpToolCallStatusCompleted,
  failed: styles.acpToolCallStatusFailed,
};

const statusLabelKey: Record<string, string> = {
  pending: 'toolCall.statusPending',
  in_progress: 'toolCall.statusInProgress',
  completed: 'toolCall.statusCompleted',
  failed: 'toolCall.statusFailed',
};

const kindIcon: Record<string, React.ReactNode> = {
  read: <FileTextOutlined />,
  edit: <EditOutlined />,
  delete: <DeleteOutlined />,
  move: <InboxOutlined />,
  search: <SearchOutlined />,
  execute: <ThunderboltOutlined />,
  think: <BulbOutlined />,
  fetch: <GlobalOutlined />,
  switch_mode: <SyncOutlined />,
};

const PREVIEW_MAX = 140;

/**
 * Extract a concise one-line text preview from a tool call's content. Used to
 * surface subagent/task progress without requiring the user to expand the card.
 * Returns null when there is no usable text content.
 */
function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function readableToolText(text: string): string {
  const decoded = decodeXmlEntities(text).trim();
  const taskResult = decoded.match(/<task\b[^>]*>\s*<task_result>([\s\S]*?)<\/task_result>\s*<\/task>/i);
  if (taskResult?.[1]?.trim()) return taskResult[1].trim();
  return text;
}

function previewText(toolCall: ToolCallState): string | null {
  const content = toolCall.content;
  if (!content || content.length === 0) return null;
  for (const item of content) {
    if (item.type === 'content') {
      const c = item as unknown as { content?: { text?: string } };
      const text = c.content?.text;
      if (text && text.trim()) {
        const readable = readableToolText(text);
        const trimmed = readable.trim().replace(/\s+/g, ' ');
        return trimmed.length > PREVIEW_MAX ? `${trimmed.slice(0, PREVIEW_MAX)}…` : trimmed;
      }
    }
  }
  return null;
}

function LocationChip({ loc, onNavigate }: { loc: ToolCallLocation; onNavigate?: ToolCallCardProps['onNavigate'] }) {
  const basename = loc.path.replace(/\\/g, '/').split('/').pop() || loc.path;

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onNavigate?.(loc.path, loc.line);
  };

  return (
    <span
      className={styles.acpToolCallLocation}
      onClick={handleClick}
      title={`${loc.path}${loc.line != null ? `:${loc.line}` : ''}`}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onNavigate?.(loc.path, loc.line);
        }
      }}
    >
      <span className={styles.acpToolCallLocationIcon}><FileTextOutlined /></span>
      <span className={styles.acpToolCallLocationPath}>
        {basename}
        {loc.line != null && <span className={styles.acpToolCallLocationLine}>:{loc.line}</span>}
      </span>
    </span>
  );
}

export const ToolCallCard = React.memo(function ToolCallCard({ toolCall, onNavigate, expanded, onExpandedChange }: ToolCallCardProps) {
  const { t } = useI18n();
  const hasContent = toolCall.content && toolCall.content.length > 0;
  const hasLocations = toolCall.locations && toolCall.locations.length > 0;

  // Subagent/task detection uses the typed `sourceToolName` (GJC wire identity
  // via `_meta.gjcToolName`, surfaced by the GJC mapper) — NEVER title parsing.
  const sourceName = toolCall.sourceToolName;
  const isSubagent = !!sourceName && isSubagentToolName(sourceName);
  const statusKey = statusLabelKey[toolCall.status ?? 'pending'];
  const preview = previewText(toolCall);
  const failureText = toolCall.status === 'failed' && typeof toolCall.rawOutput === 'string' && toolCall.rawOutput.trim()
    ? toolCall.rawOutput.trim()
    : null;
  const isActive = toolCall.status === 'pending' || toolCall.status === 'in_progress';
  // A concise progress line is shown while collapsed so subagent/task progress
  // is visible without expanding. Falls back to a placeholder for an active
  // subagent that has not yet produced output.
  const collapsedPreview = !expanded
    ? preview ?? failureText ?? (isSubagent && isActive ? t('toolCall.noPreview') : null)
    : null;

  return (
    <div className={styles.acpToolCall} data-subagent={isSubagent ? 'true' : 'false'}>
      <button
        className={styles.acpToolCallHeader}
        onClick={() => onExpandedChange(!expanded)}
        aria-expanded={expanded}
      >
        <span className={`${styles.acpToolCallStatus} ${statusClass[String(toolCall.status)] || ''}`} />
        {toolCall.kind && (
          <span className={styles.acpToolCallKind} title={toolCall.kind}>
            {kindIcon[toolCall.kind] || <ToolOutlined />}
          </span>
        )}
        {isSubagent && (
          <span className={styles.acpToolCallSubagentBadge} title={t('toolCall.subagentHint')}>
            {t('toolCall.subagentBadge')}
          </span>
        )}
        <span className={styles.acpToolCallName}>{toolCall.title}</span>
        <span className={styles.acpToolCallStatusText}>{t(statusKey)}</span>
        <span className={`${styles.acpToolCallChevron}${expanded ? ` ${styles.acpToolCallChevronOpen}` : ''}`}>
          <RightOutlined />
        </span>
      </button>
      {/* Concise progress preview — visible only while collapsed so subagent/task
          progress is clear without expanding. The full body renders below when open. */}
      {collapsedPreview && (
        <div className={styles.acpToolCallPreview} data-testid="tool-call-preview">
          {collapsedPreview}
        </div>
      )}
      {expanded && hasLocations && (
        <div className={styles.acpToolCallLocations}>
          {toolCall.locations!.map((loc, i) => (
            <LocationChip key={`${loc.path}:${loc.line ?? ''}-${i}`} loc={loc} onNavigate={onNavigate} />
          ))}
        </div>
      )}
      {expanded && hasContent && (
        <div className={styles.acpToolCallBody}>
          {toolCall.content!.map((item, i) => {
            switch (item.type) {
              case 'content': {
                const c = item as unknown as { content: { type: string; text?: string } };
                return <pre key={i} className={styles.acpToolCallContentText}>{readableToolText(c.content.text ?? '')}</pre>;
              }
              case 'diff': {
                const d = item as unknown as { path: string; oldText?: string | null; newText: string };
                return (
                  <DiffView
                    key={i}
                    diffs={[{ path: d.path, oldText: d.oldText ?? undefined, newText: d.newText }]}
                  />
                );
              }
              default:
                return null;
            }
          })}
        </div>
      )}
      {expanded && failureText && !hasContent && (
        <div className={styles.acpToolCallBody}>
          <pre className={styles.acpToolCallContentText}>{failureText}</pre>
        </div>
      )}
    </div>
  );
});
