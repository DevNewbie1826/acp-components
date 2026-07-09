import React, { useCallback, useEffect, useRef, useMemo, useState } from 'react';
import {
  FileTextOutlined,
  CloseOutlined,
  PaperClipOutlined,
  PauseOutlined,
  ArrowUpOutlined,
} from '@ant-design/icons';
import type { ContentBlock, AvailableCommand, PromptCapabilities } from '@acp-components/core';
import { CommandPalette } from '../command-palette';
import { useI18n } from '../../i18n';
import styles from './chat-composer.module.scss';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Pure presentational composer. Owns only attachment state + the slash-command
 * palette; the text value is controlled by the caller, and sending / cancelling
 * is delegated entirely to {@link ChatComposerProps.onSend} /
 * {@link ChatComposerProps.onCancel}. The component never touches the prompt
 * action or the acp store — that wiring lives in the host (ChatView,
 * NewSessionView, …).
 */
export interface ChatComposerProps {
  /** Controlled text value. */
  value: string;
  /** Called on every text change. */
  onChange: (value: string) => void;
  /**
   * Send the assembled content blocks (text + attached files, already shaped
   * per `promptCapabilities`). The composer clears its attachments only after
   * this resolves successfully; on rejection the attachments (and the caller's
   * text value) are kept so the user can retry the exact same payload.
   */
  onSend: (blocks: ContentBlock[]) => void | Promise<void>;
  /** Queue a prompt to run after the current turn completes. */
  onQueue?: (blocks: ContentBlock[]) => void | Promise<void>;
  /** Send a steering prompt into the currently-running turn. */
  onSteer?: (blocks: ContentBlock[]) => void | Promise<void>;
  /** Called when the cancel button is clicked (shown while `isStreaming`). */
  onCancel?: () => void;
  /** Show the cancel button instead of send (agent is generating). */
  isStreaming: boolean;
  /** Disable the whole composer (e.g. no session yet). */
  /**
   * When set, the send button is disabled (textarea stays editable so the user
   * can still compose) and its title shows this reason — e.g. the owning agent
   * is disconnected. A send attempted while this is set is refused.
   */
  sendDisabledReason?: string;
  disabled?: boolean;
  /** Override the textarea placeholder. */
  placeholder?: string;
  /** Drives attachment content-block shape (image / resource / link). */
  promptCapabilities?: PromptCapabilities;
  /** Slash-command catalog; when empty the palette never opens. */
  availableCommands?: AvailableCommand[];
  /**
   * Predicate the host uses to coordinate with core delivery state. On a send
   * rejection, the composer only resurrects the text + attachments when this
   * reports the prompt was NOT delivered (e.g. the owning agent/client was
   * absent or the session could not be reached). When omitted, the composer
   * conservatively treats any thrown error as undelivered so callers that lack
   * core coordination can still retry — but hosts wired to core (ChatView)
   * should always supply this so a delivered-but-errored turn is never restored
   * (which would silently duplicate the message on retry).
   */
  isUndeliveredError?: (err: unknown) => boolean;
}

interface AttachedFile {
  file: File;
  previewUrl: string | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getCommandQuery(value: string, cursorPos: number): { query: string; slashIndex: number } | null {
  const beforeCursor = value.slice(0, cursorPos);
  const slashIdx = beforeCursor.lastIndexOf('/');

  if (slashIdx === -1) return null;
  if (slashIdx > 0 && beforeCursor[slashIdx - 1] !== ' ') return null;

  const afterSlash = beforeCursor.slice(slashIdx + 1);
  if (afterSlash.includes(' ')) return null;

  return { query: afterSlash, slashIndex: slashIdx };
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const LEADING_SLASH_LITERAL_ESCAPE = '\u200B';

function shouldEscapeLeadingSlashLiteral(text: string, availableCommands?: AvailableCommand[]): boolean {
  const match = /^\/([^\s]*)/.exec(text);
  if (!match) return false;
  const commandName = match[1];
  if (!commandName) return false;
  return !(availableCommands ?? []).some((cmd) => cmd.name === commandName);
}

function normalizePromptText(text: string, availableCommands?: AvailableCommand[]): string {
  return shouldEscapeLeadingSlashLiteral(text, availableCommands)
    ? `${LEADING_SLASH_LITERAL_ESCAPE}${text}`
    : text;
}

async function buildContentBlocks(
  text: string,
  attachedFiles: AttachedFile[],
  promptCapabilities?: PromptCapabilities,
  availableCommands?: AvailableCommand[],
): Promise<ContentBlock[]> {
  const blocks: ContentBlock[] = [];

  for (const af of attachedFiles) {
    const { file } = af;
    if (file.type.startsWith('image/')) {
      const data = await fileToBase64(file);
      blocks.push({
        type: 'image',
        data,
        mimeType: file.type,
        uri: `file://${file.name}`,
        _meta: null,
        annotations: null,
      });
    } else if (promptCapabilities?.embeddedContext) {
      const data = await fileToBase64(file);
      blocks.push({
        type: 'resource',
        resource: {
          blob: data,
          uri: `file://${file.name}`,
          mimeType: file.type || undefined,
        },
        _meta: null,
        annotations: null,
      });
    } else {
      blocks.push({
        type: 'resource_link',
        uri: `file://${file.name}`,
        name: file.name,
        mimeType: file.type || undefined,
        size: file.size,
        _meta: null,
        annotations: null,
      });
    }
  }

  if (text.trim()) {
    blocks.push({ type: 'text', text: normalizePromptText(text, availableCommands), _meta: null, annotations: null });
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// ChatComposer
// ---------------------------------------------------------------------------

export function ChatComposer({
  value,
  onChange,
  onSend,
  onQueue,
  onSteer,
  onCancel,
  isStreaming,
  disabled = false,
  sendDisabledReason,
  placeholder,
  promptCapabilities,
  availableCommands,
  isUndeliveredError,
}: ChatComposerProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // IME composition tracker. Korean/CJK IMEs fire keydown with keyCode 229
  // (and isComposing === true) while a candidate is being composed; the Enter
  // that confirms the candidate must reach the IME, never the send path OR the
  // command-palette select path, or the final syllable is dropped / sent early.
  // The guard below (handleKeyDown) hard-blocks BOTH Enter paths while composing.
  const isComposingRef = useRef(false);
  const latestValueRef = useRef(value);
  const { t } = useI18n();

  const [paletteSuppressed, setPaletteSuppressed] = useState(false);

  const commandState = useMemo(() => {
    if (!availableCommands || availableCommands.length === 0) return null;
    const pos = textareaRef.current?.selectionStart ?? value.length;
    return getCommandQuery(value, pos);
  }, [value, availableCommands]);


  useEffect(() => {
    latestValueRef.current = value;
  }, [value]);


  const filteredCommands = useMemo(() => {
    if (!commandState || !commandState.query) return availableCommands ?? [];
    const q = commandState.query.toLowerCase();
    return (availableCommands ?? []).filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
    );
  }, [availableCommands, commandState]);

  const showPalette =
    commandState !== null &&
    !paletteSuppressed &&
    (commandState.query.length === 0 || filteredCommands.length > 0);

  const closePalette = useCallback(() => {
    setActiveIndex(0);
    setPaletteSuppressed(true);
  }, []);

  const selectCommand = useCallback(
    (cmd: AvailableCommand) => {
      if (!commandState) return;
      const before = value.slice(0, commandState.slashIndex);
      const cursorPos = textareaRef.current?.selectionStart ?? commandState.slashIndex;
      const after = value.slice(cursorPos);
      const insertion = `/${cmd.name} `;
      const newValue = before + insertion + after;
      onChange(newValue);
      setActiveIndex(0);
      setPaletteSuppressed(true);
      const cursorTarget = before.length + insertion.length;
      setTimeout(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(cursorTarget, cursorTarget);
        }
      }, 0);
    },
    [value, commandState, onChange]
  );

  const submitText = useCallback(
    async (text: string, mode: 'send' | 'queue' | 'steer' = 'send') => {
      const handler =
        mode === 'steer'
          ? onSteer
          : mode === 'queue'
            ? onQueue
            : isStreaming && onQueue
              ? onQueue
              : onSend;

      if (
        (!text.trim() && attachedFiles.length === 0) ||
        !handler ||
        disabled ||
        isSending ||
        sendDisabledReason ||
        (isStreaming && mode === 'send' && !onQueue) ||
        (mode === 'queue' && !onQueue) ||
        (mode === 'steer' && !onSteer)
      ) {
        return;
      }

      const sentFiles = attachedFiles;
      const blocks = await buildContentBlocks(text, sentFiles, promptCapabilities, availableCommands);
      // Clear immediately once the user explicitly submits. Prompt/queue/steer
      // delivery may stay pending until the agent finishes streaming; waiting
      // would make the composer look stuck. If delivery fails before reaching a
      // valid session, restore the exact payload unless the user already started
      // typing a replacement while the request was in flight.
      setIsSending(true);
      onChange('');
      latestValueRef.current = '';
      setAttachedFiles([]);
      try {
        await handler(blocks);
      } catch (err) {
        // Only resurrect the payload when the prompt never reached a valid
        // session. A delivered-but-errored turn (e.g. a mid-stream transport
        // failure after the agent received the prompt) must NOT be restored —
        // doing so would silently duplicate the message on retry. Coordinate
        // with the host's core delivery knowledge via `isUndeliveredError`
        // when available; without it, conservatively treat any thrown error as
        // undelivered so a caller lacking core coordination can still retry.
        const undelivered = isUndeliveredError ? isUndeliveredError(err) : true;
        if (undelivered && latestValueRef.current === '') {
          onChange(text);
          latestValueRef.current = text;
        }
        if (undelivered) {
          setAttachedFiles((current) => (current.length === 0 ? sentFiles : current));
        }
        console.error(`Failed to ${mode} prompt:`, err);
      } finally {
        setIsSending(false);
      }
    },
    [isStreaming, disabled, isSending, sendDisabledReason, attachedFiles, onSend, onQueue, onSteer, onChange, promptCapabilities, availableCommands, isUndeliveredError]
  );

  const handleSend = useCallback(async () => {
    await submitText(value);
  }, [value, submitText]);

  const handleSteer = useCallback(async () => {
    await submitText(value, 'steer');
  }, [value, submitText]);

  const selectAndSendCommand = useCallback(
    async (cmd: AvailableCommand) => {
      if (!commandState) return;
      const before = value.slice(0, commandState.slashIndex);
      const cursorPos = textareaRef.current?.selectionStart ?? commandState.slashIndex;
      const after = value.slice(cursorPos);
      const finalText = before + `/${cmd.name} ` + after;
      setActiveIndex(0);
      await submitText(finalText);
    },
    [value, commandState, submitText]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Korean/CJK IME safety: an in-progress composition owns every keystroke.
      // The Enter that confirms a composition candidate arrives with keyCode 229
      // and/or isComposing === true; it must reach the IME, never the send path
      // (palette Enter included) — otherwise the final syllable is dropped or the
      // partial composition is sent early.
      const composing =
        isComposingRef.current ||
        e.nativeEvent.isComposing === true ||
        e.keyCode === 229;

      if (showPalette && !composing) {
        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault();
            setActiveIndex((i) => Math.min(i + 1, filteredCommands.length - 1));
            return;
          case 'ArrowUp':
            e.preventDefault();
            setActiveIndex((i) => Math.max(i - 1, 0));
            return;
          case 'Enter':
            if (!e.shiftKey && !e.ctrlKey && !e.metaKey && filteredCommands[activeIndex]) {
              e.preventDefault();
              selectAndSendCommand(filteredCommands[activeIndex]);
              return;
            }
            break;
          case 'Escape':
            e.preventDefault();
            closePalette();
            return;
          case 'Tab':
            if (filteredCommands[activeIndex]) {
              e.preventDefault();
              selectCommand(filteredCommands[activeIndex]);
              return;
            }
            break;
        }
      }

      // Hard IME guard: never send while composing, regardless of which Enter
      // path would otherwise fire.
      if (composing) return;

      if (e.key !== 'Enter' || showPalette) return;

      // Shift+Enter is a literal newline in the textarea.
      if (e.shiftKey) return;

      if (e.ctrlKey || e.metaKey) {
        if (isStreaming && onSteer) {
          e.preventDefault();
          handleSteer();
        }
        return;
      }

      e.preventDefault();
      handleSend();
    },
    [showPalette, filteredCommands, activeIndex, selectCommand, selectAndSendCommand, closePalette, handleSend, handleSteer, isStreaming, onSteer]
  );

  const handleAttachClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const addFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;

    const newEntries: AttachedFile[] = files.map((file) => ({
      file,
      previewUrl: file.type.startsWith('image/') ? null : null,
    }));
    setAttachedFiles((prev) => [...prev, ...newEntries]);

    // Generate previews for image files asynchronously
    for (const entry of newEntries) {
      if (entry.file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = () => {
          setAttachedFiles((prev) =>
            prev.map((af) =>
              af.file === entry.file ? { ...af, previewUrl: reader.result as string } : af
            )
          );
        };
        reader.readAsDataURL(entry.file);
      }
    }
  }, []);

  const handleFilesChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));

    // Reset input so the same file can be re-selected
    e.target.value = '';
  }, [addFiles]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (disabled || e.dataTransfer.types.includes('Files') === false) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setIsDraggingFile(true);
  }, [disabled]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDraggingFile(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    if (disabled) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    setIsDraggingFile(false);
    addFiles(files);
  }, [addFiles, disabled]);

  const handleRemoveFile = useCallback((index: number) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const prevQuery = useRef(commandState?.query);
  if (commandState?.query !== prevQuery.current) {
    prevQuery.current = commandState?.query;
    if (activeIndex !== 0) {
      setActiveIndex(0);
    }
  }

  const canSend =
    (value.trim().length > 0 || attachedFiles.length > 0) &&
    !disabled &&
    !isSending &&
    !sendDisabledReason &&
    (!isStreaming || !!onQueue);
  const sendTitle = sendDisabledReason ?? (isStreaming && onQueue ? t('composer.queue') : t('composer.send'));

  return (
    <div
      className={`${styles.acpChatComposer}${isDraggingFile ? ` ${styles.acpChatComposerDragging}` : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {showPalette && (
        <CommandPalette
          inline
          open
          query={commandState.query}
          activeIndex={activeIndex}
          commands={availableCommands!}
          onSelect={selectCommand}
          onClose={closePalette}
          className={styles.acpComposerPalette}
        />
      )}
      <div className={styles.acpChatComposerForm}>
        <div className={styles.acpChatComposerBody}>
          {attachedFiles.length > 0 && (
            <div className={styles.acpChatComposerFileList}>
              {attachedFiles.map((af, i) => (
                <div key={`${af.file.name}-${i}`} className={styles.acpChatComposerFileChip}>
                  {af.previewUrl ? (
                    <img src={af.previewUrl} alt={af.file.name} className={styles.acpChatComposerFileThumb} />
                  ) : (
                    <span className={styles.acpChatComposerFileThumb}><FileTextOutlined /></span>
                  )}
                  <span className={styles.acpChatComposerFileName}>{af.file.name}</span>
                  <span className={styles.acpChatComposerFileSize}>{formatFileSize(af.file.size)}</span>
                  <button
                    className={styles.acpChatComposerFileRemove}
                    onClick={() => handleRemoveFile(i)}
                    aria-label={t('composer.removeFileAriaLabel')}
                  >
                    <CloseOutlined />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={textareaRef}
            className={styles.acpChatComposerInput}
            placeholder={placeholder ?? t('composer.placeholder')}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              setActiveIndex(0);
              setPaletteSuppressed(false);
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onBlur={() => showPalette && closePalette()}
            rows={1}
            disabled={disabled}
            aria-label={t('composer.ariaLabel')}
          />
          <div className={styles.acpChatComposerActions}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={handleFilesChange}
            />
            <button
              className={styles.acpChatComposerAttachBtn}
              onClick={handleAttachClick}
              disabled={disabled}
              aria-label={t('composer.attachFileAriaLabel')}
              title={t('composer.attachFile')}
            >
              <PaperClipOutlined />
            </button>
            {isStreaming && (
              <button
                className={styles.acpChatComposerCancel}
                onClick={onCancel}
                disabled={!onCancel}
                aria-label={t('composer.cancelAriaLabel')}
                title={!onCancel ? 'Agent is working — wait for the response before sending another message' : t('composer.cancel')}
                type="button"
              >
                <PauseOutlined />
              </button>
            )}
            <button
              className={styles.acpChatComposerSend}
              onClick={handleSend}
              disabled={!canSend}
              aria-label={t('composer.sendAriaLabel')}
              title={sendTitle}
              type="button"
            >
              <ArrowUpOutlined />
            </button>
          </div>
        </div>
      </div>

    </div>
  );
}
