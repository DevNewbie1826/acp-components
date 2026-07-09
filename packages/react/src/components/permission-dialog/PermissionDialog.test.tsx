import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { PermissionDialog } from './PermissionDialog';

// usePermission is the only non-trivial dependency; mock it so the dialog's
// render/approve/reject contract can be exercised in isolation.
const mocks = vi.hoisted(() => ({
  currentRequest: null as unknown as any,
  respond: vi.fn(),
  deny: vi.fn(),
}));

vi.mock('../../hooks/usePermission', () => ({
  usePermission: () => ({
    currentRequest: mocks.currentRequest,
    respond: mocks.respond,
    deny: mocks.deny,
  }),
}));

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string) =>
      ({
        'permission.ariaLabel': 'Permission required',
        'permission.title': 'Permission Required',
        'permission.description': 'The agent wants to execute a tool that requires your approval.',
        'permission.deny': 'Deny',
        'permission.allow': 'Allow',
      }[key] ?? key),
  }),
}));

function makeRequest(
  options: Array<{ kind: string; optionId: string; name: string }>,
  sessionId = 's1',
) {
  return {
    id: 'req-1',
    sessionId,
    toolCall: { title: 'Run shell command', rawInput: { command: 'rm -rf /' } },
    options,
    resolve: vi.fn(),
    reject: vi.fn(),
  } as any;
}

describe('PermissionDialog', () => {
  beforeEach(() => {
    mocks.currentRequest = null;
    mocks.respond.mockReset();
    mocks.deny.mockReset();
  });

  it('renders nothing when there is no pending permission request', () => {
    render(<PermissionDialog sessionId="s1" />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders the pending request and routes an allow choice to respond()', () => {
    mocks.currentRequest = makeRequest([
      { kind: 'allow_once', optionId: 'allow-1', name: 'Allow once' },
      { kind: 'reject_once', optionId: 'reject-1', name: 'Reject' },
    ]);

    render(<PermissionDialog sessionId="s1" />);

    // Visible pending permission UI — never hidden behind connection state.
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Run shell command')).toBeTruthy();
    // Backend offered a deny option, so it is rendered and NO duplicate
    // synthesized Reject is added.
    expect(screen.getAllByRole('button')).toHaveLength(2);

    fireEvent.click(screen.getByText('Allow once'));
    expect(mocks.respond).toHaveBeenCalledWith('s1', 'allow-1');
    expect(mocks.deny).not.toHaveBeenCalled();
  });

  it('synthesizes an always-available Reject via deny() when no deny option is offered', () => {
    mocks.currentRequest = makeRequest([
      { kind: 'allow_once', optionId: 'allow-1', name: 'Allow once' },
      { kind: 'allow_always', optionId: 'allow-2', name: 'Allow always' },
    ]);

    render(<PermissionDialog sessionId="s1" />);

    // Two allow options + one synthesized Reject = three action buttons.
    expect(screen.getAllByRole('button')).toHaveLength(3);

    fireEvent.click(screen.getByText('Deny'));
    expect(mocks.deny).toHaveBeenCalledWith('s1');
    expect(mocks.respond).not.toHaveBeenCalled();
  });

  it('routes a backend deny option through respond() with its optionId', () => {
    mocks.currentRequest = makeRequest([
      { kind: 'allow_once', optionId: 'allow-1', name: 'Allow once' },
      { kind: 'reject_always', optionId: 'reject-1', name: 'Never allow' },
    ]);

    render(<PermissionDialog sessionId="s1" />);

    fireEvent.click(screen.getByText('Never allow'));
    expect(mocks.respond).toHaveBeenCalledWith('s1', 'reject-1');
    expect(mocks.deny).not.toHaveBeenCalled();
  });

  it('responds using the request session id when rendering a fallback request', () => {
    mocks.currentRequest = makeRequest([
      { kind: 'allow_once', optionId: 'allow-1', name: 'Allow once' },
    ], 'subagent-session');

    render(<PermissionDialog sessionId="parent-session" />);

    fireEvent.click(screen.getByText('Allow once'));
    expect(mocks.respond).toHaveBeenCalledWith('subagent-session', 'allow-1');
  });
});
