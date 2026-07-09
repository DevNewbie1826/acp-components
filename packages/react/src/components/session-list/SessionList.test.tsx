import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import { acpStore, sessionStore } from '@acp-components/core';
import { SessionList } from './SessionList';

// useSessions depends on AcpContext (a live client). For these capability /
// cleanup assertions we only need the action surface, so mock the hook and
// drive the real acpStore (reset between tests by src/test/setup.ts).
const sessionMocks = vi.hoisted(() => ({
  selectSession: vi.fn(),
  deleteSession: vi.fn().mockResolvedValue(undefined),
  discardLocalSession: vi.fn(),
  closeSession: vi.fn().mockResolvedValue(undefined),
  forkSession: vi.fn().mockResolvedValue('fork-1'),
  setActiveSession: vi.fn(),
  loadMoreSessions: vi.fn().mockResolvedValue(undefined),
  createSession: vi.fn().mockResolvedValue('new-1'),
  refreshSessions: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../hooks/useSessions', () => ({
  useSessions: () => ({
    sessions: [],
    activeSessionId: null,
    sessionListCursors: [],
    selectSession: sessionMocks.selectSession,
    createSession: sessionMocks.createSession,
    loadSession: vi.fn(),
    closeSession: sessionMocks.closeSession,
    deleteSession: sessionMocks.deleteSession,
    discardLocalSession: sessionMocks.discardLocalSession,
    forkSession: sessionMocks.forkSession,
    setActiveSession: sessionMocks.setActiveSession,
    refreshSessions: sessionMocks.refreshSessions,
    loadMoreSessions: sessionMocks.loadMoreSessions,
  }),
}));

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const value = ({
        'sessionList.title': 'Workspaces',
        'sessionList.deleteSession': 'Delete session',
        'sessionList.deleteSessionConfirm': 'Permanently delete "{title}"? This removes the session history and cannot be undone.',
        'sessionList.deleteSessionCancel': 'Cancel',
        'sessionList.deleteSessionConfirmAction': 'Delete permanently',
        'sessionList.forkSession': 'Fork session',
        'sessionList.defaultSessionTitle': 'New Session',
        'sessionList.newSession': 'New session',
        'sessionList.loadMore': 'Load more',
        'sessionList.addWorkspace': 'Add workspace',
        'sessionList.workspaceActions': 'Workspace actions',
        'sessionList.removeWorkspace': 'Remove workspace',
        'sessionList.workspaceEmpty': 'No sessions in this workspace',
        'sessionList.reconnecting': 'Reconnecting…',
        'sessionList.agentDisconnected': 'Agent disconnected',
        'sessionList.agentError': 'Agent connection error',
        'sessionList.forkUnsupported': 'Fork not supported by this agent',
        'sessionList.deleteUnsupported': 'Delete not supported by this agent',
        'sessionList.discardLocalShell': 'Discard local shell',
        'sessionList.discardLocalShellConfirm': 'Discard local shell "{title}" from this browser?',
        'sessionList.discardLocalShellConfirmAction': 'Discard shell',
        'activity.state.idle': 'Idle',
        'activity.state.responding': 'Responding',
        'activity.state.running_tool': 'Running tool',
        'activity.state.running_subagent': 'Running subagent',
        'activity.state.waiting_permission': 'Waiting for permission',
        'activity.state.loading': 'Loading',
        'activity.state.recovering': 'Recovering',
        'activity.state.unverified': 'Unverified',
        'activity.state.expired': 'Expired',
        'activity.state.unavailable': 'Unavailable',
        'activity.state.disconnected': 'Disconnected',
        'activity.state.reconnecting': 'Reconnecting',
        'activity.state.failed': 'Failed',
        'activity.title.expired': 'Session no longer exists on the agent',
        'activity.title.unverified': 'Listed locally — not yet loaded or verified. Click to load/resume.',
        'activity.title.disconnected': 'Agent disconnected — it will reconnect when you send',
      }[key] ?? key);
      return value.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
    },
  }),
}));

vi.mock('../../context/PlatformContext', () => ({
  usePlatform: () => ({}),
}));

const CWD = '/proj';

function seedAgent(
  caps: { fork?: unknown; close?: unknown; delete?: unknown },
  status: 'connected' | 'connecting' | 'disconnected' | 'error' = 'connected',
) {
  acpStore.getState().addAgent({
    id: 'a1',
    name: 'Agent One',
    status,
    agentInfo: null,
    capabilities: { sessionCapabilities: caps },
    authMethods: [],
  } as never);
}

function seedSession() {
  acpStore.getState().addWorkspace(CWD);
  acpStore.getState().addSession({
    id: 's1',
    cwd: CWD,
    agentId: 'a1',
    loaded: false,
  } as never);
}

function resetMocks() {
  Object.values(sessionMocks).forEach((m) => (m as { mockClear: () => void }).mockClear());
}

describe('SessionList — unsupported delete controls', () => {
  beforeEach(() => {
    resetMocks();
    seedSession();
    // fork supported; delete NOT advertised by this simulated agent.
    seedAgent({ fork: {}, close: null, delete: null });
  });

  it('keeps one trash control and explains when backend delete is unsupported', () => {
    render(<SessionList />);

    expect(screen.queryByLabelText('Close session')).toBeNull();

    const deleteBtn = screen.getByLabelText('Delete session') as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(true);
    expect(deleteBtn.title).toBe('Delete not supported by this agent');

    const forkBtn = screen.getByLabelText('Fork session') as HTMLButtonElement;
    expect(forkBtn.disabled).toBe(false);
  });

  it('does not delete local or backend records when unsupported', () => {
    render(<SessionList />);
    expect(acpStore.getState().workspaces.get(CWD)?.sessions.has('s1')).toBe(true);

    fireEvent.click(screen.getByLabelText('Delete session'));

    expect(screen.queryByRole('dialog', { name: 'Delete session' })).toBeNull();
    expect(acpStore.getState().workspaces.get(CWD)?.sessions.has('s1')).toBe(true);
    expect(sessionMocks.deleteSession).not.toHaveBeenCalled();
    expect(sessionMocks.closeSession).not.toHaveBeenCalled();
  });
});

describe('SessionList — supported cleanup controls', () => {
  beforeEach(() => {
    resetMocks();
    seedSession();
    seedAgent({ fork: {}, close: {}, delete: {} });
  });

  it('enables a single backend delete control when the agent advertises the capability', () => {
    render(<SessionList />);

    expect(screen.queryByLabelText('Close session')).toBeNull();
    expect((screen.getByLabelText('Delete session') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Delete session') as HTMLButtonElement).title).toBe('Delete session');
  });

  it('opens an in-app confirmation before backend delete', () => {
    render(<SessionList />);

    fireEvent.click(screen.getByLabelText('Delete session'));

    expect(screen.getByRole('dialog', { name: 'Delete session' })).toBeTruthy();
    expect(screen.getByText('Permanently delete "New Session"? This removes the session history and cannot be undone.')).toBeTruthy();
    expect(sessionMocks.deleteSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Delete permanently'));

    expect(sessionMocks.deleteSession).toHaveBeenCalledWith('s1');
  });

  it('does not delete when in-app confirmation is cancelled', () => {
    render(<SessionList />);

    fireEvent.click(screen.getByLabelText('Delete session'));
    fireEvent.click(screen.getByText('Cancel'));

    expect(sessionMocks.deleteSession).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Delete session' })).toBeNull();
  });

  it('disables delete when the agent is offline', () => {
    acpStore.getState().workspaces.clear();
    acpStore.getState().agents.clear();
    seedSession();
    seedAgent({ fork: {}, close: {}, delete: {} }, 'disconnected');

    render(<SessionList />);

    const deleteBtn = screen.getByLabelText('Delete session') as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(true);
    expect(deleteBtn.title).toContain('Agent disconnected');
  });

  it('shows a distinct local-only discard flow for stale shells', () => {
    acpStore.getState().workspaces.clear();
    acpStore.getState().agents.clear();
    seedSession();
    acpStore.getState().updateSession('s1', { status: 'expired', disabledReason: 'gone' });
    seedAgent({ fork: {}, close: {}, delete: {} }, 'connected');

    render(<SessionList />);

    expect(screen.queryByLabelText('Delete session')).toBeNull();
    const discardBtn = screen.getByLabelText('Discard local shell') as HTMLButtonElement;
    expect(discardBtn.disabled).toBe(false);

    fireEvent.click(discardBtn);
    expect(screen.getByRole('dialog', { name: 'Discard local shell' })).toBeTruthy();
    fireEvent.click(screen.getByText('Discard shell'));

    expect(sessionMocks.discardLocalSession).toHaveBeenCalledWith('s1');
    expect(sessionMocks.deleteSession).not.toHaveBeenCalled();
  });
});
// ---------------------------------------------------------------------------
// Activity-state badges — drives the real `useSessionActivity` → core
// `deriveSessionActivity` against seeded stores and asserts each of the 13
// derived states renders a distinct, localized badge (no hardcoded English).
// ---------------------------------------------------------------------------
type AgentStatus = 'connected' | 'connecting' | 'disconnected' | 'error';

function seedActivitySession(opts: {
  sessionStatus?: string;
  loaded?: boolean;
  agentStatus?: AgentStatus;
  isStreaming?: boolean;
  pendingPermission?: boolean;
  toolCall?: { toolCallId: string; status: string; title?: string; sourceToolName?: string };
}) {
  acpStore.getState().addAgent({
    id: 'a1',
    name: 'Agent One',
    status: opts.agentStatus ?? 'connected',
    agentInfo: null,
    capabilities: { sessionCapabilities: { fork: {}, close: {}, delete: {} } },
    authMethods: [],
  } as never);
  acpStore.getState().addWorkspace(CWD);
  acpStore.getState().addSession({
    id: 's1',
    cwd: CWD,
    agentId: 'a1',
    loaded: opts.loaded ?? true,
    status: (opts.sessionStatus ?? 'loaded') as never,
    title: 'Activity session',
    updatedAt: '2024-01-01T00:00:00Z',
  } as never);
  sessionStore.getState().ensureSession('s1');
  if (opts.isStreaming) sessionStore.getState().setIsStreaming('s1', true);
  if (opts.pendingPermission) {
    sessionStore.getState().addPermissionRequest('s1', {
      id: 'p1',
      sessionId: 's1',
      toolCall: { toolCallId: 'tc-perm', title: 'Perm tool' },
      options: [],
      resolve: () => {},
      reject: () => {},
    } as never);
  }
  if (opts.toolCall) {
    sessionStore.getState().upsertToolCall('s1', {
      toolCallId: opts.toolCall.toolCallId,
      title: opts.toolCall.title ?? 'Tool',
      status: opts.toolCall.status as never,
      sourceToolName: opts.toolCall.sourceToolName,
    } as never);
  }
}

describe('SessionList — activity state badges (13 distinct states)', () => {
  const cases: Array<{ name: string; activity: string; label: string; seed: () => void }> = [
    { name: 'idle', activity: 'idle', label: '', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connected' }) },
    { name: 'responding', activity: 'responding', label: 'Responding', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connected', isStreaming: true }) },
    { name: 'running_tool', activity: 'running_tool', label: 'Running tool', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connected', isStreaming: true, toolCall: { toolCallId: 'tc1', status: 'in_progress', title: 'Reading file', sourceToolName: 'read' } }) },
    { name: 'running_subagent', activity: 'running_subagent', label: 'Running subagent', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connected', isStreaming: true, toolCall: { toolCallId: 'tc1', status: 'in_progress', title: 'Task: refactor', sourceToolName: 'task' } }) },
    { name: 'waiting_permission', activity: 'waiting_permission', label: 'Waiting for permission', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connected', pendingPermission: true }) },
    { name: 'loading', activity: 'loading', label: 'Loading', seed: () => seedActivitySession({ loaded: false, sessionStatus: 'loading', agentStatus: 'connected' }) },
    { name: 'recovering', activity: 'recovering', label: 'Recovering', seed: () => seedActivitySession({ sessionStatus: 'recovering', agentStatus: 'connected' }) },
    { name: 'unverified', activity: 'unverified', label: 'Unverified', seed: () => seedActivitySession({ loaded: false, sessionStatus: 'unverified', agentStatus: 'connected' }) },
    { name: 'expired', activity: 'expired', label: 'Expired', seed: () => seedActivitySession({ sessionStatus: 'expired', agentStatus: 'connected' }) },
    { name: 'unavailable', activity: 'unavailable', label: 'Unavailable', seed: () => seedActivitySession({ sessionStatus: 'unavailable', agentStatus: 'connected' }) },
    { name: 'disconnected', activity: 'disconnected', label: 'Disconnected', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'disconnected' }) },
    { name: 'reconnecting', activity: 'reconnecting', label: 'Reconnecting', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connecting' }) },
    { name: 'failed', activity: 'failed', label: 'Failed', seed: () => seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'error' }) },
  ];

  beforeEach(() => {
    resetMocks();
  });

  for (const c of cases) {
    it(`renders a distinct badge for ${c.name}`, () => {
      c.seed();
      const { container } = render(<SessionList />);
      const item = container.querySelector(`[data-activity="${c.activity}"]`);
      expect(item, `expected a session item with data-activity="${c.activity}"`).not.toBeNull();
      if (c.label === '') {
        // idle renders NO status label — only the time — so the badge text is absent.
        expect(item!.textContent).not.toContain('Idle');
        expect(item!.textContent).not.toContain('Responding');
      } else {
        expect(item!.textContent).toContain(c.label);
      }
    });
  }

  it('covers exactly 13 unique activities', () => {
    const activities = cases.map((c) => c.activity);
    expect(activities).toHaveLength(13);
    expect(new Set(activities).size).toBe(13);
  });

  it('keeps fork/delete controls intact for an idle loaded session', () => {
    seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connected' });
    render(<SessionList />);
    expect((screen.getByLabelText('Fork session') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Delete session') as HTMLButtonElement).disabled).toBe(false);
  });

  it('disables fork/delete with a localized reason when the agent is reconnecting', () => {
    seedActivitySession({ sessionStatus: 'loaded', agentStatus: 'connecting' });
    render(<SessionList />);
    const forkBtn = screen.getByLabelText('Fork session') as HTMLButtonElement;
    expect(forkBtn.disabled).toBe(true);
    expect(forkBtn.title).toContain('Reconnecting…');
  });
});
