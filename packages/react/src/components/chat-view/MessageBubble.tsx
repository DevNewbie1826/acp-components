import React from 'react';
import { FileTextOutlined, LinkOutlined } from '@ant-design/icons';
import type { Message, MessagePart, SessionKey } from '@acp-components/core';
import type { ContentBlock } from '@acp-components/core';
import { sessionStore } from '@acp-components/core';
import { useI18n } from '../../i18n';
import { Markdown } from '../markdown';
import { ToolCallCard } from './ToolCallCard';
import { ThoughtView } from './ThoughtView';
import { PlanView } from './PlanView';
import styles from './chat-view.module.scss';
import { formatMessageTimestamp } from './formatTimestamp';

const agentTimestampStyle: React.CSSProperties = {
  fontSize: '11px',
  color: 'var(--acp-color-text-muted)',
  marginTop: '8px',
  display: 'block',
  lineHeight: 1.4,
};

export interface MessageBubbleProps {
  sessionKey: SessionKey | null;
  messages: Message[];
  isStreaming?: boolean;
  onNavigateFile?: (path: string, line?: number | null) => void;
}

function renderContent(content: ContentBlock) {
  if ('annotations' in content && content.annotations != null) return null;
  switch (content.type) {
    case 'text':
      return <Markdown>{(content as { text: string }).text}</Markdown>;
    case 'resource': {
      const res = content as { resource: { uri: string; text?: string; mimeType?: string } };
      const rawName = res.resource.uri.split('/').pop() || res.resource.uri;
      const fileName = decodeURIComponent(rawName);
      return (
        <div className={styles.acpMessageBubbleResource}>
          <span><FileTextOutlined /></span>
          <div>
            <div className={styles.acpMessageBubbleResourceName}>{fileName}</div>
          </div>
        </div>
      );
    }
    case 'resource_link': {
      const link = content as { uri: string; name: string };
      return (
        <div className={styles.acpMessageBubbleResource}>
          <span><LinkOutlined /></span>
          <span className={styles.acpMessageBubbleResourceName}>{link.name || link.uri}</span>
        </div>
      );
    }
    case 'image': {
      const img = content as { data: string; mimeType: string; uri?: string | null };
      const src = `data:${img.mimeType};base64,${img.data}`;
      return (
        <img
          className={styles.acpMessageBubbleImage}
          src={src}
          alt={img.uri || 'image'}
        />
      );
    }
    default:
      return null;
  }
}

function renderPart(
  part: MessagePart,
  partIndex: number,
  sessionKey: SessionKey | null,
  messageId: string,
  isStreaming?: boolean,
  onNavigateFile?: (path: string, line?: number | null) => void,
) {
  function setThoughtExpanded(value: boolean) {
    if (!sessionKey) return;
    sessionStore.getState().setPartExpanded(sessionKey, messageId, partIndex, value);
  }

  switch (part.type) {
    case 'thought': {
      const expanded = part.expanded ?? false;
      return (
        <ThoughtView
          key={partIndex}
          thought={part.thought}
          isStreaming={!!isStreaming}
          expanded={expanded}
          onExpandedChange={setThoughtExpanded}
        />
      );
    }
    case 'tool_calls':
      return part.toolCalls.map((tc) => {
        const tcExpanded = tc.expanded ?? false;
        function setTcExpanded(value: boolean) {
          if (!sessionKey) return;
          sessionStore.getState().setToolCallExpanded(sessionKey, tc.toolCallId, value);
        }
        return (
          <ToolCallCard
            key={tc.toolCallId}
            sessionKey={sessionKey}
            toolCall={tc}
            onNavigate={onNavigateFile}
            expanded={tcExpanded}
            onExpandedChange={setTcExpanded}
          />
        );
      });
    case 'content':
      return part.content.map((block, j) => (
        <React.Fragment key={j}>{renderContent(block)}</React.Fragment>
      ));
    case 'plan':
      if (!part.plan.every((e) => e.status === 'completed')) return null;
      return <PlanView key={partIndex} entries={part.plan} isStreaming={false} />;
  }
}

function areMessagesEqual(a: Message[], b: Message[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface AgentMessageProps {
  message: Message;
  sessionKey: SessionKey | null;
  isStreaming: boolean;
  onNavigateFile?: (path: string, line?: number | null) => void;
}

const AgentMessage = React.memo(function AgentMessage({
  message,
  sessionKey,
  isStreaming,
  onNavigateFile,
}: AgentMessageProps) {
  const { t } = useI18n();
  const lastPartIndex = message.parts.length - 1;
  const lastPart = message.parts[lastPartIndex];
  const thoughtStillStreaming = isStreaming && lastPart?.type === 'thought';

  return (
    <>
      {message.parts.map((part, j) => {
        const isStreamingThought = j === lastPartIndex && thoughtStillStreaming;
        return renderPart(part, j, sessionKey, message.id, isStreamingThought, onNavigateFile);
      })}
      {message.stopReason && (
        <div className={styles.acpMessageBubbleStopReason}>
          {t(`stopReason.${message.stopReason}`)}
        </div>
      )}
    </>
  );
});

export const MessageBubble = React.memo(function MessageBubble({ sessionKey, messages, isStreaming = false, onNavigateFile }: MessageBubbleProps) {
  const { t, i18n } = useI18n();
  const lastIdx = messages.length - 1;
  const lastMessage = messages[lastIdx];
  const timeLabel = lastMessage?.timestamp ? formatMessageTimestamp(lastMessage.timestamp, i18n.language) : '';

  return (
    <div className={`${styles.acpMessageBubble} ${styles.acpMessageBubbleAgent}`}>
      <div className={styles.acpMessageBubbleContent}>
        {messages.map((msg, i) => (
          <AgentMessage
            key={msg.id}
            message={msg}
            sessionKey={sessionKey}
            isStreaming={isStreaming && i === lastIdx}
            onNavigateFile={onNavigateFile}
          />
        ))}
        {timeLabel && (
          <time
            style={agentTimestampStyle}
            dateTime={lastMessage?.timestamp ? new Date(lastMessage.timestamp).toISOString() : undefined}
            aria-label={t('message.receivedAt', { time: timeLabel })}
          >
            {timeLabel}
          </time>
        )}
      </div>
    </div>
  );
}, (prevProps, nextProps) => {
  return (
    prevProps.sessionKey === nextProps.sessionKey &&
    prevProps.isStreaming === nextProps.isStreaming &&
    prevProps.onNavigateFile === nextProps.onNavigateFile &&
    areMessagesEqual(prevProps.messages, nextProps.messages)
  );
});
