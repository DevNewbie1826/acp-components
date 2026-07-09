import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { UserMessageActions } from './UserMessageActions';

const mocks = vi.hoisted(() => ({
  writeText: vi.fn(),
}));

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string) => ({
      'userMessage.copy': 'Copy',
      'userMessage.edit': 'Edit',
      'userMessage.editUnsupported': 'Message editing is not supported by the current ACP protocol; copy or send a new message instead.',
    }[key] ?? key),
  }),
}));

vi.mock('../../context/PlatformContext', () => ({
  usePlatform: () => ({ clipboard: { writeText: mocks.writeText } }),
}));

describe('UserMessageActions capability gating', () => {
  beforeEach(() => {
    mocks.writeText.mockReset();
  });

  it('copies text but disables backend edit when ACP edit is unsupported', async () => {
    render(<UserMessageActions textContent="hello" />);

    fireEvent.click(screen.getByLabelText('Copy'));
    expect(mocks.writeText).toHaveBeenCalledWith('hello');

    const edit = screen.getByLabelText(/Message editing is not supported/) as HTMLButtonElement;
    expect(edit.disabled).toBe(true);
    fireEvent.click(edit);
  });

  it('enables edit only when a supported edit handler is explicitly supplied', () => {
    const onEdit = vi.fn();
    render(<UserMessageActions textContent="hello" supportsEdit onEdit={onEdit} />);

    const edit = screen.getByLabelText('Edit') as HTMLButtonElement;
    expect(edit.disabled).toBe(false);
    fireEvent.click(edit);
    expect(onEdit).toHaveBeenCalledWith('hello');
  });
});
