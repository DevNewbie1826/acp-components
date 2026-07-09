import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatComposer } from './ChatComposer';

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string) => ({
      'composer.placeholder': 'Type a message...',
      'composer.ariaLabel': 'Message input',
      'composer.attachFileAriaLabel': 'Attach file',
      'composer.attachFile': 'Attach file',
      'composer.sendAriaLabel': 'Send message',
      'composer.send': 'Send',
      'composer.cancelAriaLabel': 'Cancel',
      'composer.queue': 'Queue',
      'composer.cancel': 'Cancel',
      'composer.removeFileAriaLabel': 'Remove file',
    }[key] ?? key),
  }),
}));

function ControlledComposer({
  initial = 'hello',
  onSend,
  availableCommands,
}: {
  initial?: string;
  onSend: React.ComponentProps<typeof ChatComposer>['onSend'];
  availableCommands?: React.ComponentProps<typeof ChatComposer>['availableCommands'];
}) {
  const [value, setValue] = useState(initial);
  return (
    <ChatComposer
      value={value}
      onChange={setValue}
      onSend={onSend}
      isStreaming={false}
      availableCommands={availableCommands}
    />
  );
}

describe('ChatComposer send clearing', () => {
  it('clears the input immediately after send instead of waiting for the agent response', async () => {
    const onSend = vi.fn(() => new Promise<void>(() => {}));

    render(<ControlledComposer onSend={onSend} />);
    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => {
      expect((screen.getByLabelText('Message input') as HTMLTextAreaElement).value).toBe('');
    });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('restores the exact input when the send fails before delivery', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onSend = vi.fn().mockRejectedValue(new Error('network down'));

    render(<ControlledComposer onSend={onSend} />);
    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => {
      expect((screen.getByLabelText('Message input') as HTMLTextAreaElement).value).toBe('hello');
    });
    errorSpy.mockRestore();
  });

  it('sends literal slash-prefixed paths when no command matches', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const text = '/tmp/acp-components-analysis/packages/react/src/components/ 이 폴더 안의 내용 ㅎ';

    render(
      <ControlledComposer
        initial={text}
        onSend={onSend}
        availableCommands={[
          { name: 'model', description: 'Show current model' },
          { name: 'jobs', description: 'Show jobs' },
        ]}
      />,
    );

    fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Enter' });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0]).toEqual([
      { type: 'text', text: `\u200B${text}`, _meta: null, annotations: null },
    ]);
  });

  it('does not escape known slash commands', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const text = '/model gpt-5.5';

    render(
      <ControlledComposer
        initial={text}
        onSend={onSend}
        availableCommands={[
          { name: 'model', description: 'Show current model' },
          { name: 'jobs', description: 'Show jobs' },
        ]}
      />,
    );

    fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Enter' });

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0]).toEqual([
      { type: 'text', text, _meta: null, annotations: null },
    ]);
  });
});

describe('ChatComposer keyboard, queue, steer, and attachments', () => {
  it('keeps Shift+Enter as a newline shortcut instead of sending', () => {
    const onSend = vi.fn();

    render(<ControlledComposer onSend={onSend} />);
    fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Enter', shiftKey: true });

    expect(onSend).not.toHaveBeenCalled();
  });

  it('queues a normal Enter submit while the agent is streaming', async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn().mockResolvedValue(undefined);

    function StreamingComposer() {
      const [value, setValue] = useState('next turn');
      return (
        <ChatComposer
          value={value}
          onChange={setValue}
          onSend={onSend}
          onQueue={onQueue}
          isStreaming
        />
      );
    }

    render(<StreamingComposer />);
    fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Enter' });

    await waitFor(() => {
      expect(onQueue).toHaveBeenCalledTimes(1);
    });
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Message input') as HTMLTextAreaElement).value).toBe('');
  });

  it('uses Ctrl+Enter as a steering submit while the agent is streaming', async () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    const onSteer = vi.fn().mockResolvedValue(undefined);

    function StreamingComposer() {
      const [value, setValue] = useState('steer now');
      return (
        <ChatComposer
          value={value}
          onChange={setValue}
          onSend={onSend}
          onQueue={onQueue}
          onSteer={onSteer}
          isStreaming
        />
      );
    }

    render(<StreamingComposer />);
    fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Enter', ctrlKey: true });

    await waitFor(() => {
      expect(onSteer).toHaveBeenCalledTimes(1);
    });
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('accepts dropped files as attachments and sends them with the prompt', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' });

    render(<ControlledComposer initial="" onSend={onSend} />);

    fireEvent.drop(screen.getByLabelText('Message input'), {
      dataTransfer: {
        files: [file],
      },
    });

    expect(await screen.findByText('note.txt')).toBeDefined();

    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(onSend.mock.calls[0]?.[0]).toEqual([
      {
        type: 'resource_link',
        uri: 'file://note.txt',
        name: 'note.txt',
        mimeType: 'text/plain',
        size: 5,
        _meta: null,
        annotations: null,
      },
    ]);
  });
});
