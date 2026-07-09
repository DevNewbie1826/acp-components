import React from 'react';
import { usePermission } from '../../hooks/usePermission';
import type { SessionId } from '@acp-components/core';
import { useI18n } from '../../i18n';
import styles from './permission-dialog.module.scss';
import { ActionButton, DialogSurface } from '../ui';

export interface PermissionDialogProps {
  sessionId: SessionId | null;
}

export function PermissionDialog({ sessionId }: PermissionDialogProps) {
  const { currentRequest, respond, deny } = usePermission(sessionId);
  const { t } = useI18n();


  // The ONLY render gate is "is there a pending request?"
  // Never gate on unrelated transport/connection state: a backend-originated
  // permission request that reached this client must always surface so it is
  // neither dropped nor silently buried behind a connecting/disconnected banner.
  if (!currentRequest) return null;

  const targetSessionId = currentRequest.sessionId;
  const isAllowKind = (kind: string) => kind === 'allow_once' || kind === 'allow_always';
  const firstAllow = currentRequest.options.find((o) => isAllowKind(o.kind));
  // Reject must ALWAYS be reachable. If the backend already offers a deny-kind
  // option it is rendered below; otherwise we synthesize one via deny() so the
  // user is never forced into approving just because no deny option was listed.
  const hasDenyOption = currentRequest.options.some((o) => !isAllowKind(o.kind));

  return (
    <DialogSurface
      title={t('permission.title')}
      description={t('permission.description')}
      ariaLabel={t('permission.ariaLabel')}
      width="md"
      initialFocus
      actions={
        <>
          {/* Synthesized Reject — only when the backend offered no deny-kind
              option — guarantees an always-available reject path via the
              existing deny() permission action. */}
          {!hasDenyOption && (
            <ActionButton
              variant="secondary"
              size="touch"
              onClick={() => deny(targetSessionId)}
            >
              {t('permission.deny')}
            </ActionButton>
          )}
          {currentRequest.options.map((option) => (
            <ActionButton
              key={option.optionId}
              variant={isAllowKind(option.kind) ? 'primary' : 'secondary'}
              size="touch"
              onClick={() => respond(targetSessionId, option.optionId)}
              autoFocus={option.optionId === firstAllow?.optionId}
            >
              {option.name}
            </ActionButton>
          ))}
        </>
      }
    >
      <div className={styles.acpPermissionDialogTool}>
        <div className={styles.acpPermissionDialogToolName}>{currentRequest.toolCall.title || 'Tool call'}</div>
        {currentRequest.toolCall.rawInput != null && (
          <pre className={styles.acpPermissionDialogToolArgs}>
            {JSON.stringify(currentRequest.toolCall.rawInput, null, 2)}
          </pre>
        )}
      </div>
    </DialogSurface>
  );
}
