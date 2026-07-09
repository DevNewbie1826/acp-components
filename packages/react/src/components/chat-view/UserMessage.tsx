import React, { useMemo } from 'react';
import { FileTextOutlined, LinkOutlined } from '@ant-design/icons';
import type { Message } from '@acp-components/core';
import type { ContentBlock } from '@acp-components/core';
import { useI18n } from '../../i18n';
import { Markdown } from '../markdown';
import { UserMessageActions } from './UserMessageActions';
import styles from './user-message.module.scss';
import { formatMessageTimestamp } from './formatTimestamp';

const userTimestampStyle: React.CSSProperties = {
  fontSize: '11px',
  color: 'var(--acp-color-text-muted)',
  marginTop: '4px',
  width: '100%',
  textAlign: 'right',
  lineHeight: 1.4,
};

export interface UserMessageProps {
  message: Message;
}

interface ParsedContent {
  textBlocks: ContentBlock[];
  attachmentBlocks: ContentBlock[];
  textContent: string;
}

function parseContent(message: Message): ParsedContent {
  const textBlocks: ContentBlock[] = [];
  const attachmentBlocks: ContentBlock[] = [];
  const texts: string[] = [];

  for (const part of message.parts) {
    if (part.type === 'content') {
      for (const block of part.content) {
        if ('annotations' in block && block.annotations != null) continue;
        if (block.type === 'text') {
          textBlocks.push(block);
          texts.push((block as { text: string }).text);
        } else {
          attachmentBlocks.push(block);
        }
      }
    }
  }

  return { textBlocks, attachmentBlocks, textContent: texts.join('\n') };
}

function renderAttachment(block: ContentBlock) {
  switch (block.type) {
    case 'image': {
      const img = block as { data: string; mimeType: string; uri?: string | null };
      const src = `data:${img.mimeType};base64,${img.data}`;
      return (
        <div key={img.uri || img.data.slice(0, 20)} className={`${styles.acpUserMessageAttachment} ${styles.acpUserMessageAttachmentImage}`}>
          <img src={src} alt={img.uri || 'image'} />
        </div>
      );
    }
    case 'resource': {
      const res = block as { resource: { uri: string; text?: string; mimeType?: string } };
      const rawName = res.resource.uri.split('/').pop() || res.resource.uri;
      const fileName = decodeURIComponent(rawName);
      return (
        <div key={res.resource.uri} className={styles.acpUserMessageAttachment}>
          <span><FileTextOutlined /></span>
          <span>{fileName}</span>
        </div>
      );
    }
    case 'resource_link': {
      const link = block as { uri: string; name: string };
      return (
        <div key={link.uri} className={styles.acpUserMessageAttachment}>
          <span><LinkOutlined /></span>
          <span>{link.name || link.uri}</span>
        </div>
      );
    }
    default:
      return null;
  }
}

export const UserMessage = React.memo(function UserMessage({ message }: UserMessageProps) {
  const { t, i18n } = useI18n();
  const { textBlocks, attachmentBlocks, textContent } = useMemo(
    () => parseContent(message),
    [message]
  );
  const timeLabel = message.timestamp ? formatMessageTimestamp(message.timestamp, i18n.language) : '';

  return (
    <div className={styles.acpUserMessage}>
      <div className={styles.acpUserMessageBubble}>
        {attachmentBlocks.length > 0 && (
          <div className={styles.acpUserMessageAttachments}>
            {attachmentBlocks.map(renderAttachment)}
          </div>
        )}
        {textBlocks.map((block, i) => {
          const text = (block as { text: string }).text;
          return <Markdown key={i}>{text}</Markdown>;
        })}
      </div>
        {timeLabel && (
          <time
            style={userTimestampStyle}
            dateTime={message.timestamp ? new Date(message.timestamp).toISOString() : undefined}
            aria-label={t('message.sentAt', { time: timeLabel })}
          >
            {timeLabel}
          </time>
        )}
      {textContent && (
        <UserMessageActions textContent={textContent} />
      )}
      {message.stopReason && (
        <div className={styles.acpUserMessageStopReason}>{t(`stopReason.${message.stopReason}`)}</div>
      )}
    </div>
  );
});
