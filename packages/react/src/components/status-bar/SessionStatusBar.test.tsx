import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { acpStore, sessionStore, agentNoticeStore } from '@acp-components/core';
import { SessionStatusBar } from './SessionStatusBar';

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const value = ({
        'statusBar.ariaLabel': 'Current session status',
        'statusBar.subagentBadge': 'Subagent',
        'statusBar.permissionCount': 'Waiting for permission · {count}',
        'statusBar.noticeAriaLabel': 'Agent runtime notices',
        'statusBar.noticeBadge': 'Notice',
        'statusBar.phaseBadge': 'Phase',
        'statusBar.subagentNoticeBadge': 'Subagent',
        'statusBar.unknownNoticeBadge': 'Unknown',
        'statusBar.subagentSteerText': 'subagent steer',
        'statusBar.toolLabel': 'Tool',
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
        'activity.title.idle': 'Session is idle',
        'activity.title.disconnected': 'Agent disconnected — it will reconnect when you send',
        'activity.title.expired': 'Session no longer exists on the agent',
      }[key] ?? key);
      return value.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
    },
  }),
}));

const CWD = '/proj';

type AgentStatus = 'connected' | 'connecting' | 'disconnected' | 'error';

function seed(opts: {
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
    capabilities: { sessionCapabilities: { list: true } },
    authMethods: [],
  } as never);
  acpStore.getState().addWorkspace(CWD);
  acpStore.getState().addSession({
    id: 's1',
    cwd: CWD,
    agentId: 'a1',
    loaded: opts.loaded ?? true,
    status: (opts.sessionStatus ?? 'loaded') as never,
    title: 'Session',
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

beforeEach(() => {
  acpStore.setState({ agents: new Map(), workspaces: new Map(), activeSessionId: null, pendingAuth: null });
  sessionStore.setState({ sessions: new Map() });
  agentNoticeStore.setState({ noticesBySession: new Map(), globalNotices: [] });
});

describe('SessionStatusBar — activity label + detail', () => {
  it('renders nothing when there is no session', () => {
    const { container } = render(<SessionStatusBar sessionId={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the idle label for a loaded, connected, idle session', () => {
    seed({ sessionStatus: 'loaded', agentStatus: 'connected' });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('idle');
    expect(bar.textContent).toContain('Idle');
  });

  it('shows the tool title for running_tool', () => {
    seed({
      sessionStatus: 'loaded',
      agentStatus: 'connected',
      isStreaming: true,
      toolCall: { toolCallId: 'tc1', status: 'in_progress', title: 'Reading file', sourceToolName: 'read' },
    });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('running_tool');
    expect(bar.textContent).toContain('Running tool');
    expect(bar.textContent).toContain('Reading file');
  });

  it('shows the subagent badge and tool title for running_subagent (no title parsing)', () => {
    seed({
      sessionStatus: 'loaded',
      agentStatus: 'connected',
      isStreaming: true,
      toolCall: { toolCallId: 'tc1', status: 'in_progress', title: 'Refactor module', sourceToolName: 'task' },
    });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('running_subagent');
    expect(bar.textContent).toContain('Running subagent');
    expect(bar.textContent).toContain('Subagent');
    expect(bar.textContent).toContain('Refactor module');
  });

  it('prefers the active subagent tool for detail when another tool is also active', () => {
    seed({
      sessionStatus: 'loaded',
      agentStatus: 'connected',
      isStreaming: true,
      toolCall: { toolCallId: 'tc1', status: 'in_progress', title: 'Bash still running', sourceToolName: 'bash' },
    });
    sessionStore.getState().upsertToolCall('s1', {
      toolCallId: 'tc2',
      title: 'Subagent job',
      status: 'in_progress',
      sourceToolName: 'task',
    } as never);
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('running_subagent');
    expect(bar.textContent).toContain('Subagent job');
    expect(bar.textContent).not.toContain('Bash still running');
  });

  it('shows the permission count for waiting_permission', () => {
    seed({ sessionStatus: 'loaded', agentStatus: 'connected', pendingPermission: true });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('waiting_permission');
    expect(bar.textContent).toContain('Waiting for permission · 1');
  });

  it('shows Reconnecting for connecting + loaded', () => {
    seed({ sessionStatus: 'loaded', agentStatus: 'connecting' });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('reconnecting');
    expect(bar.textContent).toContain('Reconnecting');
  });

  it('shows Disconnected for disconnected + loaded', () => {
    seed({ sessionStatus: 'loaded', agentStatus: 'disconnected' });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('disconnected');
    expect(bar.textContent).toContain('Disconnected');
  });

  it('shows Failed for an agent connection error', () => {
    seed({ sessionStatus: 'loaded', agentStatus: 'error' });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('failed');
    expect(bar.textContent).toContain('Failed');
  });

  it('shows Expired for an expired session', () => {
    seed({ sessionStatus: 'expired', agentStatus: 'connected' });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('expired');
    expect(bar.textContent).toContain('Expired');
  });

  it('shows Unverified for a not-loaded session', () => {
    seed({ loaded: false, sessionStatus: 'unverified', agentStatus: 'connected' });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.getAttribute('data-activity')).toBe('unverified');
    expect(bar.textContent).toContain('Unverified');
  });

  it('shows recent GJC runtime notices for the session', () => {
    seed({ sessionStatus: 'loaded', agentStatus: 'connected' });
    agentNoticeStore.getState().addNotice({
      id: 'n1',
      method: 'gjc/phase',
      kind: 'phase',
      sessionId: 's1',
      phase: 'auto_retry_start',
      params: { sessionId: 's1', phase: 'auto_retry_start' },
      timestamp: Date.now(),
    });
    render(<SessionStatusBar sessionId="s1" />);
    const bar = screen.getByRole('status');
    expect(bar.textContent).toContain('Phase');
    expect(bar.textContent).toContain('auto_retry_start');
  });
});
