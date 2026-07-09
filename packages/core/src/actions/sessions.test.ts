import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createSession,
  forkSession,
  loadSession,
  selectSession,
  closeSession,
  deleteSession,
  discardLocalSession,
  refreshSessions,
  loadMoreSessions,
  setSessionConfigOption,
  reconcileWorkspaceOnConnect,
} from './sessions';
import { acpStore } from '../store/acpStore';
import { sessionStore } from '../store/sessionStore';
import type {
  NewSessionResponse,
  LoadSessionResponse,
  ListSessionsResponse,
  SetSessionConfigOptionResponse,
  ForkSessionResponse,
  SessionInfo,
  SessionConfigOption,
} from '@agentclientprotocol/sdk';

/**
 * Minimal fake AcpClient implementing only the methods `sessions.ts` calls.
 * Each method is a vi.fn so tests can assert call args + preset responses.
 */
function makeFakeClient(overrides: Partial<Record<string, ReturnType<typeof vi.fn>>> = {}) {
  return {
    newSession: vi.fn(),
    forkSession: vi.fn(),
    loadSession: vi.fn(),
    resumeSession: vi.fn(),
    closeSession: vi.fn(),
    deleteSession: vi.fn(),
    listSessions: vi.fn(),
    setSessionConfigOption: vi.fn(),
    ensureConnected: vi.fn().mockResolvedValue(undefined),
    // Capability probes default off so reconciliation is capability-safe.
    canListSessions: vi.fn().mockReturnValue(false),
    canResumeSession: vi.fn().mockReturnValue(false),
    canLoadSession: vi.fn().mockReturnValue(false),
    ...overrides,
  };
}

function resetStores(): void {
  acpStore.setState({
    agents: new Map(),
    workspaces: new Map(),
    activeSessionId: null,
    pendingAuth: null,
  });
  sessionStore.setState({ sessions: new Map() });
}

const CWD = '/proj';
const AGENT = 'agent-1';

beforeEach(() => {
  resetStores();
});

describe('createSession', () => {
  it('creates the session meta + store entry and applies configOptions', async () => {
    acpStore.getState().addWorkspace(CWD);
    const configOptions: SessionConfigOption[] = [
      { id: 'model', type: 'select', name: 'Model', options: [] } as unknown as SessionConfigOption,
    ];
    const res: NewSessionResponse = { sessionId: 's1', configOptions };
    const client = makeFakeClient({ newSession: vi.fn().mockResolvedValue(res) });

    const id = await createSession(client as never, AGENT, CWD);

    expect(id).toBe('s1');
    expect(client.newSession).toHaveBeenCalledWith(CWD);
    const acp = acpStore.getState();
    expect(acp.workspaces.get(CWD)!.sessions.get('s1')!).toMatchObject({ id: 's1', cwd: CWD, agentId: AGENT, loaded: true });
    const sess = sessionStore.getState().sessions.get('s1')!;
    expect(sess).toBeDefined();
    expect(sess.configOptions).toBe(configOptions);
  });

  it('works when configOptions is absent', async () => {
    acpStore.getState().addWorkspace(CWD);
    const res: NewSessionResponse = { sessionId: 's2', configOptions: null };
    const client = makeFakeClient({ newSession: vi.fn().mockResolvedValue(res) });
    await createSession(client as never, AGENT, CWD);
    expect(sessionStore.getState().sessions.get('s2')!.configOptions).toEqual([]);
  });
});

describe('forkSession', () => {
  it('throws when the source session is not in any workspace', async () => {
    const client = makeFakeClient();
    await expect(forkSession(client as never, 'missing')).rejects.toThrow(/not found in any workspace/);
  });

  it('reuses the source session’s agentId and cwd', async () => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 'src', cwd: CWD, agentId: AGENT, loaded: true });
    const res: ForkSessionResponse = { sessionId: 'fork-1' };
    const client = makeFakeClient({ forkSession: vi.fn().mockResolvedValue(res) });

    const id = await forkSession(client as never, 'src');

    expect(id).toBe('fork-1');
    expect(client.forkSession).toHaveBeenCalledWith('src', CWD);
    const forked = acpStore.getState().workspaces.get(CWD)!.sessions.get('fork-1')!;
    expect(forked).toMatchObject({ id: 'fork-1', cwd: CWD, agentId: AGENT, loaded: true });
  });
});

describe('loadSession', () => {
  it('resets the session store entry and applies configOptions + marks loaded', async () => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: false });
    sessionStore.getState().ensureSession('s1');
    sessionStore.getState().addMessage('s1', { id: 'm', role: 'user', parts: [], timestamp: 0 });

    const configOptions: SessionConfigOption[] = [];
    const res: LoadSessionResponse = { configOptions };
    const client = makeFakeClient({
      canLoadSession: vi.fn().mockReturnValue(true),
      loadSession: vi.fn().mockResolvedValue(res),
    });

    await loadSession(client as never, 's1', CWD);

    // The action calls the client with positional args; AcpClient wraps them
    // into the SDK request object internally.
    expect(client.loadSession).toHaveBeenCalledWith('s1', CWD);
    expect(sessionStore.getState().sessions.get('s1')!.messages).toEqual([]);
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.get('s1')!.loaded).toBe(true);
  });

  it('preserves history streamed during session/load replay', async () => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: false });
    sessionStore.getState().ensureSession('s1');
    sessionStore.getState().addMessage('s1', { id: 'stale', role: 'user', parts: [], timestamp: 0 });

    const client = makeFakeClient({
      canLoadSession: vi.fn().mockReturnValue(true),
      loadSession: vi.fn().mockImplementation(async () => {
        sessionStore.getState().appendContent('s1', 'replayed-user', 'user', {
          type: 'text',
          text: 'previous question',
          annotations: null,
          _meta: null,
        });
        sessionStore.getState().appendContent('s1', 'replayed-agent', 'agent', {
          type: 'text',
          text: 'previous answer',
          annotations: null,
          _meta: null,
        });
        return { configOptions: null } as LoadSessionResponse;
      }),
    });

    await loadSession(client as never, 's1', CWD);

    const messages = sessionStore.getState().sessions.get('s1')!.messages;
    expect(messages.map((m) => m.id)).toEqual(['replayed-user', 'replayed-agent']);
  });
  it('marks stale active tool calls as failed after session/load history replay ends', async () => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: false });
    sessionStore.getState().ensureSession('s1');

    const client = makeFakeClient({
      canLoadSession: vi.fn().mockReturnValue(true),
      loadSession: vi.fn().mockImplementation(async () => {
        sessionStore.getState().upsertToolCall('s1', {
          toolCallId: 'read-1',
          title: 'read',
          status: 'in_progress',
          kind: 'read',
          content: [],
        });
        return { configOptions: null } as LoadSessionResponse;
      }),
    });

    await loadSession(client as never, 's1', CWD);

    const tc = sessionStore.getState().sessions.get('s1')!.pendingToolCalls.get('read-1')!;
    expect(tc.status).toBe('failed');
    expect(tc.rawOutput).toContain('unknown after session replay');
  });

  it('preserves active tool calls after session/load when server marks the session running', async () => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: false, running: true });
    sessionStore.getState().ensureSession('s1');

    const client = makeFakeClient({
      canLoadSession: vi.fn().mockReturnValue(true),
      loadSession: vi.fn().mockImplementation(async () => {
        sessionStore.getState().upsertToolCall('s1', {
          toolCallId: 'read-1',
          title: 'read',
          status: 'in_progress',
          kind: 'read',
          content: [],
        });
        return { configOptions: null } as LoadSessionResponse;
      }),
    });

    await loadSession(client as never, 's1', CWD);

    const tc = sessionStore.getState().sessions.get('s1')!.pendingToolCalls.get('read-1')!;
    expect(tc.status).toBe('in_progress');
  });
});

describe('selectSession', () => {
  beforeEach(() => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: true });
  });

  it('reconnects/resumes when the session is already loaded', async () => {
    const client = makeFakeClient({
      canResumeSession: vi.fn().mockReturnValue(true),
      resumeSession: vi.fn().mockResolvedValue({}),
    });
    await selectSession(client as never, 's1');
    expect(acpStore.getState().activeSessionId).toBe('s1');
    expect(client.ensureConnected).toHaveBeenCalled();
    expect(client.resumeSession).toHaveBeenCalledWith('s1', CWD);
    expect(client.loadSession).not.toHaveBeenCalled();
  });

  it('marks stale active tool calls as failed after selecting an already-loaded idle session', async () => {
    sessionStore.getState().ensureSession('s1');
    sessionStore.getState().upsertToolCall('s1', {
      toolCallId: 'read-1',
      title: 'read',
      status: 'in_progress',
      kind: 'read',
      content: [],
    });

    const client = makeFakeClient({
      canResumeSession: vi.fn().mockReturnValue(true),
      resumeSession: vi.fn().mockResolvedValue({}),
    });

    await selectSession(client as never, 's1');

    const tc = sessionStore.getState().sessions.get('s1')!.pendingToolCalls.get('read-1')!;
    expect(tc.status).toBe('failed');
    expect(tc.rawOutput).toContain('unknown after session replay');
  });
  it('loads the session when not yet loaded', async () => {
    acpStore.getState().updateSession('s1', { loaded: false });
    const client = makeFakeClient({
      loadSession: vi.fn().mockResolvedValue({ configOptions: null } as LoadSessionResponse),
    });
    await selectSession(client as never, 's1');
    expect(acpStore.getState().activeSessionId).toBe('s1');
    expect(client.loadSession).toHaveBeenCalled();
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.get('s1')!.loaded).toBe(true);
  });

  it('is a no-op when the session is not in any workspace', async () => {
    const client = makeFakeClient({ loadSession: vi.fn() });
    await selectSession(client as never, 'missing');
    expect(acpStore.getState().activeSessionId).toBeNull();
    expect(client.loadSession).not.toHaveBeenCalled();
  });

  it('swallows loadSession failures (agent may not support it)', async () => {
    acpStore.getState().updateSession('s1', { loaded: false });
    const client = makeFakeClient({ loadSession: vi.fn().mockRejectedValue(new Error('nope')) });
    await selectSession(client as never, 's1');
    // Still became active.
    expect(acpStore.getState().activeSessionId).toBe('s1');
  });
});

describe('closeSession / deleteSession', () => {
  beforeEach(() => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: true });
    sessionStore.getState().ensureSession('s1');
  });

  it('closeSession calls the agent and removes from both stores', async () => {
    const client = makeFakeClient({ closeSession: vi.fn().mockResolvedValue({}) });
    await closeSession(client as never, 's1');
    expect(client.closeSession).toHaveBeenCalledWith('s1');
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.has('s1')).toBe(false);
    expect(sessionStore.getState().sessions.has('s1')).toBe(false);
  });

  it('deleteSession calls the agent and removes from both stores', async () => {
    const client = makeFakeClient({ deleteSession: vi.fn().mockResolvedValue({}) });
    await deleteSession(client as never, 's1');
    expect(client.deleteSession).toHaveBeenCalledWith('s1');
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.has('s1')).toBe(false);
    expect(sessionStore.getState().sessions.has('s1')).toBe(false);
  });

  it('deleteSession preserves both stores when authoritative ACP delete fails', async () => {
    const client = makeFakeClient({ deleteSession: vi.fn().mockRejectedValue(new Error('delete failed')) });

    await expect(deleteSession(client as never, 's1')).rejects.toThrow('delete failed');

    expect(client.deleteSession).toHaveBeenCalledWith('s1');
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.has('s1')).toBe(true);
    expect(sessionStore.getState().sessions.has('s1')).toBe(true);
  });

  it('discardLocalSession removes only local stores without calling ACP delete', () => {
    discardLocalSession('s1');

    expect(acpStore.getState().workspaces.get(CWD)!.sessions.has('s1')).toBe(false);
    expect(sessionStore.getState().sessions.has('s1')).toBe(false);
  });
});

describe('refreshSessions / loadMoreSessions', () => {
  beforeEach(() => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addAgent({ id: AGENT, name: AGENT, status: 'connected', agentInfo: null, capabilities: null, authMethods: [] });
  });

  it('refreshSessions replaces that agent’s sessions and stores a next cursor', async () => {
    const sessions: SessionInfo[] = [{ sessionId: 's1', cwd: CWD, title: null, updatedAt: null }];
    const res: ListSessionsResponse = { sessions, nextCursor: 'cursor-1' };
    const client = makeFakeClient({ listSessions: vi.fn().mockResolvedValue(res) });

    await refreshSessions(client as never, AGENT, CWD);

    expect(client.listSessions).toHaveBeenCalledWith(undefined, CWD);
    const ws = acpStore.getState().workspaces.get(CWD)!;
    expect([...ws.sessions.keys()]).toEqual(['s1']);
    expect(ws.sessionListCursors.get(AGENT)).toBe('cursor-1');
  });

  it('loadMoreSessions appends sessions and advances / clears the cursor', async () => {
    const res1: ListSessionsResponse = { sessions: [{ sessionId: 's1', cwd: CWD, title: null, updatedAt: null }], nextCursor: 'cursor-2' };
    const res2: ListSessionsResponse = { sessions: [{ sessionId: 's2', cwd: CWD, title: null, updatedAt: null }], nextCursor: null };
    const client = makeFakeClient({
      listSessions: vi.fn().mockResolvedValueOnce(res1).mockResolvedValueOnce(res2),
    });

    await loadMoreSessions(client as never, AGENT, CWD, 'cursor-1');
    expect(client.listSessions).toHaveBeenLastCalledWith('cursor-1', CWD);
    expect([...acpStore.getState().workspaces.get(CWD)!.sessions.keys()]).toEqual(['s1']);

    await loadMoreSessions(client as never, AGENT, CWD, 'cursor-2');
    expect([...acpStore.getState().workspaces.get(CWD)!.sessions.keys()]).toEqual(['s1', 's2']);
    expect(acpStore.getState().workspaces.get(CWD)!.sessionListCursors.has(AGENT)).toBe(false);
  });
});

describe('session reconciliation hardening', () => {
  beforeEach(() => {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addAgent({ id: AGENT, name: AGENT, status: 'connected', agentInfo: null, capabilities: null, authMethods: [] });
  });

  it('refreshSessions preserves local sessions and marks complete-list misses expired instead of deleting', async () => {
    acpStore.getState().addSession({ id: 'local', cwd: CWD, agentId: AGENT, loaded: false, status: 'unverified' });
    const res: ListSessionsResponse = {
      sessions: [{ sessionId: 'remote', cwd: CWD, title: 'Remote', updatedAt: '2026-01-01T00:00:00Z' }],
      nextCursor: null,
    };
    const client = makeFakeClient({ listSessions: vi.fn().mockResolvedValue(res) });

    await refreshSessions(client as never, AGENT, CWD);

    const ws = acpStore.getState().workspaces.get(CWD)!;
    expect(ws.sessions.get('remote')).toMatchObject({ id: 'remote', title: 'Remote', status: 'unverified' });
    // Definitively absent from a complete list → expired, but retained (not deleted).
    expect(ws.sessions.has('local')).toBe(true);
    expect(ws.sessions.get('local')).toMatchObject({
      id: 'local',
      status: 'expired',
      disabledReason: 'Session no longer exists on the agent',
    });
  });

  it('refreshSessions does not downgrade missing sessions while pagination is incomplete', async () => {
    acpStore.getState().addSession({ id: 'local', cwd: CWD, agentId: AGENT, loaded: false, status: 'unverified' });
    const res: ListSessionsResponse = { sessions: [], nextCursor: 'cursor-2' };
    const client = makeFakeClient({ listSessions: vi.fn().mockResolvedValue(res) });

    await refreshSessions(client as never, AGENT, CWD);

    expect(acpStore.getState().workspaces.get(CWD)!.sessions.get('local')).toMatchObject({
      id: 'local',
      status: 'unverified',
    });
  });

  it('reconcileWorkspaceOnConnect follows full pagination and marks absent local sessions expired', async () => {
    acpStore.getState().addSession({ id: 'gone', cwd: CWD, agentId: AGENT, loaded: false });
    const page1: ListSessionsResponse = {
      sessions: [{ sessionId: 's1', cwd: CWD, title: null, updatedAt: null }],
      nextCursor: 'cursor-1',
    };
    const page2: ListSessionsResponse = {
      sessions: [{ sessionId: 's2', cwd: CWD, title: null, updatedAt: null }],
      nextCursor: null,
    };
    const client = makeFakeClient({
      canListSessions: vi.fn().mockReturnValue(true),
      listSessions: vi.fn().mockResolvedValueOnce(page1).mockResolvedValueOnce(page2),
    });

    await reconcileWorkspaceOnConnect(client as never, AGENT, CWD);

    expect(client.listSessions).toHaveBeenNthCalledWith(1, undefined, CWD);
    expect(client.listSessions).toHaveBeenNthCalledWith(2, 'cursor-1', CWD);
    const ws = acpStore.getState().workspaces.get(CWD)!;
    expect([...ws.sessions.keys()].sort()).toEqual(['gone', 's1', 's2']);
    expect(ws.sessions.get('gone')!.status).toBe('expired');
    expect(ws.sessions.get('s1')!.status).toBe('unverified');
  });

  it('reconcileWorkspaceOnConnect preserves current active session from fresh server list', async () => {
    acpStore.getState().addSession({ id: 'running', cwd: CWD, agentId: AGENT, loaded: true });
    acpStore.getState().setActiveSession('running');
    const client = makeFakeClient({
      canListSessions: vi.fn().mockReturnValue(true),
      listSessions: vi.fn().mockResolvedValue({
        sessions: [
          { sessionId: 'older', cwd: CWD, title: null, updatedAt: '2026-01-01T00:00:00Z' },
          { sessionId: 'running', cwd: CWD, title: null, updatedAt: '2026-01-02T00:00:00Z', _meta: { running: true } },
        ],
        nextCursor: null,
      } as ListSessionsResponse),
    });

    await reconcileWorkspaceOnConnect(client as never, AGENT, CWD);

    expect(acpStore.getState().activeSessionId).toBe('running');
  });

  it('reconcileWorkspaceOnConnect does not auto-select among multiple cold-boot sessions', async () => {
    const client = makeFakeClient({
      canListSessions: vi.fn().mockReturnValue(true),
      listSessions: vi.fn().mockResolvedValue({
        sessions: [
          { sessionId: 'huge-restore', cwd: CWD, title: 'Restore Last Goal Session', updatedAt: '2026-01-03T00:00:00Z', _meta: { running: true } },
          { sessionId: 'ordinary', cwd: CWD, title: 'Ordinary', updatedAt: '2026-01-02T00:00:00Z' },
        ],
        nextCursor: null,
      } as ListSessionsResponse),
    });

    await reconcileWorkspaceOnConnect(client as never, AGENT, CWD);

    expect(acpStore.getState().activeSessionId).toBeNull();
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.has('huge-restore')).toBe(true);
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.has('ordinary')).toBe(true);
  });

  it('reconcileWorkspaceOnConnect preserves local shells as unverified when list fails (transient)', async () => {
    acpStore.getState().addSession({ id: 'shell', cwd: CWD, agentId: AGENT, loaded: false });
    const client = makeFakeClient({
      canListSessions: vi.fn().mockReturnValue(true),
      listSessions: vi.fn().mockRejectedValue(new Error('network down')),
    });

    await reconcileWorkspaceOnConnect(client as never, AGENT, CWD);

    const ws = acpStore.getState().workspaces.get(CWD)!;
    expect(ws.sessions.has('shell')).toBe(true);
    expect(ws.sessions.get('shell')!.status).toBe('unverified');
  });

  it('reconcileWorkspaceOnConnect preserves local shells as unverified when list is not supported', async () => {
    acpStore.getState().addSession({ id: 'shell', cwd: CWD, agentId: AGENT, loaded: false });
    const client = makeFakeClient({ canListSessions: vi.fn().mockReturnValue(false) });

    await reconcileWorkspaceOnConnect(client as never, AGENT, CWD);

    expect(client.listSessions).not.toHaveBeenCalled();
    const ws = acpStore.getState().workspaces.get(CWD)!;
    expect(ws.sessions.get('shell')!.status).toBe('unverified');
  });

  it('loadSession marks a session expired when reconciliation confirms it is gone', async () => {
    acpStore.getState().addSession({ id: 's1', cwd: CWD, agentId: AGENT, loaded: false });
    const client = makeFakeClient({
      canLoadSession: vi.fn().mockReturnValue(true),
      canListSessions: vi.fn().mockReturnValue(true),
      loadSession: vi.fn().mockRejectedValue(new Error('Session s1 not found')),
      listSessions: vi.fn().mockResolvedValue({ sessions: [], nextCursor: null }),
    });

    await expect(loadSession(client as never, 's1', CWD)).rejects.toThrow(/not found/i);

    const meta = acpStore.getState().workspaces.get(CWD)!.sessions.get('s1')!;
    expect(meta.status).toBe('expired');
    expect(meta.disabledReason).toBe('Session no longer exists on the agent');
  });
});

describe('setSessionConfigOption', () => {
  beforeEach(() => {
    sessionStore.getState().ensureSession('s1');
  });

  it('applies the returned configOptions on success', async () => {
    const next: SessionConfigOption[] = [
      { id: 'model', type: 'select', name: 'Model', options: [] } as unknown as SessionConfigOption,
    ];
    const client = makeFakeClient({
      setSessionConfigOption: vi.fn().mockResolvedValue({ configOptions: next } as SetSessionConfigOptionResponse),
    });
    await setSessionConfigOption(client as never, 's1', 'model', 'gpt-4');
    expect(sessionStore.getState().sessions.get('s1')!.configOptions).toBe(next);
  });

  it('rolls back to the previous configOptions on failure', async () => {
    const prev: SessionConfigOption[] = [
      { id: 'model', type: 'select', name: 'Model', options: [] } as unknown as SessionConfigOption,
    ];
    sessionStore.getState().setConfigOptions('s1', prev);
    const client = makeFakeClient({
      setSessionConfigOption: vi.fn().mockRejectedValue(new Error('rejected')),
    });
    await setSessionConfigOption(client as never, 's1', 'model', 'bad');
    expect(sessionStore.getState().sessions.get('s1')!.configOptions).toBe(prev);
  });
});
