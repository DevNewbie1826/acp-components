import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { acpStore, sessionStore } from '@acp-components/core';
import { ChatView } from './ChatView';

const composerSpy = vi.hoisted(() => vi.fn());
vi.mock('react-virtuoso', () => ({
  Virtuoso: React.forwardRef(function MockVirtuoso(props: any, _ref: React.Ref<unknown>) {
    return <div data-testid="virtuoso">{props.data?.map((item: any, index: number) => <React.Fragment key={props.computeItemKey?.(index, item) ?? index}>{props.itemContent(index, item)}</React.Fragment>)}</div>;
  }),
}));

vi.mock('../../hooks/usePrompt', () => ({
  usePrompt: () => ({ send: vi.fn(), steer: vi.fn(), cancel: vi.fn() }),
}));

vi.mock('../../hooks/useFileViewer', () => ({
  useFileViewer: () => ({ openFile: vi.fn() }),
}));

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string) => ({
      'chat.emptyState': 'No session selected',
      'chat.title': 'Chat',
      'chat.scrollToBottom': 'Scroll to bottom',
    }[key] ?? key),
  }),
}));

vi.mock('./ChatComposer', () => ({
  ChatComposer: (props: any) => {
    composerSpy(props);
    return (
      <div data-testid="composer" data-send-disabled-reason={props.sendDisabledReason ?? ''}>
        composer
      </div>
    );
  },
}));
vi.mock('./MessageBubble', () => ({
  MessageBubble: () => <div data-testid="agent-message" />,
}));
vi.mock('./UserMessage', () => ({
  UserMessage: () => <div data-testid="user-message" />,
}));
vi.mock('./StreamingIndicator', () => ({
  StreamingIndicator: () => <div data-testid="streaming" />,
}));
vi.mock('./PlanView', () => ({
  PlanView: () => <div data-testid="plan" />,
}));
vi.mock('../session-config-panel', () => ({
  SessionConfigPanel: () => <div data-testid="session-config" />,
}));
vi.mock('../status-bar', () => ({
  UsageBar: () => <div data-testid="usage" />,
  SessionStatusBar: () => <div data-testid="session-status" />,
}));

function seedLoadedSession(status: 'connected' | 'disconnected' | 'connecting' | 'error' = 'connected') {
  acpStore.getState().addAgent({
    id: 'a1',
    name: 'Agent One',
    status,
    agentInfo: null,
    capabilities: { sessionCapabilities: { list: true }, promptCapabilities: {} },
    authMethods: [],
  } as never);
  acpStore.getState().addWorkspace('/proj');
  acpStore.getState().addSession({
    id: 's1',
    cwd: '/proj',
    agentId: 'a1',
    loaded: true,
    status: 'loaded',
    title: 'Loaded session',
  } as never);
  sessionStore.getState().ensureSession('s1');
}

beforeEach(() => {
  composerSpy.mockClear();
  acpStore.setState({
    agents: new Map(),
    workspaces: new Map(),
    activeSessionId: null,
    pendingAuth: null,
  });
  sessionStore.setState({
    sessions: new Map(),
  });
});

describe('ChatView — older history affordance', () => {
  it('hides older conversation loading when no supported cursor pagination capability exists', () => {
    seedLoadedSession();

    render(<ChatView sessionId="s1" />);

    expect(screen.queryByLabelText('Load older conversation')).toBeNull();
    expect(screen.queryByText(/Older conversation pagination is not supported/)).toBeNull();
  });

  it('shows a top-of-chat older-history button when replayed history is longer than the initial window', () => {
    seedLoadedSession();
    for (let i = 0; i < 35; i += 1) {
      sessionStore.getState().addMessage('s1', {
        id: `u${i}`,
        role: 'user',
        parts: [{ type: 'content', content: [{ type: 'text', text: `message ${i}`, _meta: null, annotations: null }] }],
        timestamp: i,
      } as never);
    }

    render(<ChatView sessionId="s1" />);

    expect(screen.getAllByTestId('user-message')).toHaveLength(30);
    expect(screen.getByRole('button', { name: 'Load older conversation' }).textContent).toContain('5 older');

    fireEvent.click(screen.getByRole('button', { name: 'Load older conversation' }));

    expect(screen.getAllByTestId('user-message')).toHaveLength(35);
    expect(screen.queryByRole('button', { name: 'Load older conversation' })).toBeNull();
  });
});

describe('ChatView — idle reconnect composer state', () => {
  it('keeps send enabled for an idle disconnected loaded session so prompt can lazily reconnect', () => {
    seedLoadedSession('disconnected');

    render(<ChatView sessionId="s1" />);

    expect(screen.getByText('Agent idle — it will reconnect when you send.')).toBeTruthy();
    expect(screen.getByTestId('composer').getAttribute('data-send-disabled-reason')).toBe('');
    expect(composerSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sendDisabledReason: undefined,
      }),
    );
  });
});
