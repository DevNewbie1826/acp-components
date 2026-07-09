import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mock AcpClient so we can drive `createAcpProvider` without a real transport.
//
// The mock's constructor pushes every created instance into the module-level
// `captured` array. Tests read `captured[0]` to emit fake SessionNotifications
// through the registered `onSessionUpdate` handler, then advance fake timers to
// exercise the 16ms chunk-batching window.
// ---------------------------------------------------------------------------

export type SessionUpdateHandler = (n: any) => void;
export type StatusHandler = (s: any) => void;

export interface CapturedClient {
  onSessionUpdateHandlers: Set<SessionUpdateHandler>;
  onStatusChangeHandlers: Set<StatusHandler>;
  connect: ReturnType<typeof vi.fn>;
  initialize: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  listSessions: ReturnType<typeof vi.fn>;
  canListSessions: ReturnType<typeof vi.fn>;
  canResumeSession: ReturnType<typeof vi.fn>;
  canLoadSession: ReturnType<typeof vi.fn>;
  resumeSession: ReturnType<typeof vi.fn>;
  loadSession: ReturnType<typeof vi.fn>;
  newSession: ReturnType<typeof vi.fn>;
  prompt: ReturnType<typeof vi.fn>;
  setPermissionHandler: ReturnType<typeof vi.fn>;
  setExtMethodHandler: ReturnType<typeof vi.fn>;
  setExtNotificationHandler: ReturnType<typeof vi.fn>;
  setLazyConnect: ReturnType<typeof vi.fn>;
  ensureConnected: ReturnType<typeof vi.fn>;
  /** Read the client's current ConnectionStatus. */
  getStatus: () => string;
  agentInfo: any;
  capabilities: any;
}

export const captured: CapturedClient[] = [];

vi.mock('./client/AcpClient', () => {
  type LazyConfig = {
    transport: unknown;
    clientInfo: unknown;
    clientCapabilities: unknown;
    onInitialized?: (res: unknown) => void;
  };

  class FakeAcpClient {
    onSessionUpdateHandlers = new Set<SessionUpdateHandler>();
    onStatusChangeHandlers = new Set<StatusHandler>();
    agentInfo = { name: 'fake-agent', version: '1.0.0' };
    capabilities = { sessionCapabilities: { list: true } };

    // Mirror the real client's lazy-connect state.
    _status = 'disconnected';
    _lazy: LazyConfig | null = null;
    _lazyInitPromise: Promise<void> | null = null;

    connect = vi.fn(async (_transport?: unknown) => {});
    initialize = vi.fn(async (_clientInfo?: unknown, _clientCapabilities?: unknown) => ({
      protocolVersion: 1,
      agentInfo: this.agentInfo,
      agentCapabilities: this.capabilities,
      authMethods: [],
    }));
    // Faithful capability probes (mirror AcpClient.canXxx).
    canListSessions = vi.fn((): boolean => !!(this.capabilities as any)?.sessionCapabilities?.list);
    canResumeSession = vi.fn((): boolean => !!(this.capabilities as any)?.sessionCapabilities?.resume);
    canLoadSession = vi.fn((): boolean => !!(this.capabilities as any)?.loadSession);
    resumeSession = vi.fn(async () => ({}));
    loadSession = vi.fn(async () => ({ configOptions: null }));
    listSessions = vi.fn(async () => ({ sessions: [], nextCursor: null }));
    newSession = vi.fn(async (..._args: unknown[]) => {
      await this.ensureConnected();
      return { sessionId: 'sess-1' };
    });
    prompt = vi.fn(async (..._args: unknown[]) => {
      await this.ensureConnected();
      return { stopReason: 'end_turn' };
    });
    disconnect = vi.fn(() => {
      this._status = 'disconnected';
      this._lazyInitPromise = null;
    });
    setPermissionHandler = vi.fn();
    setExtMethodHandler = vi.fn();
    setExtNotificationHandler = vi.fn();

    setLazyConnect = vi.fn((
      transport: unknown,
      clientInfo: unknown,
      clientCapabilities: unknown,
      onInitialized?: (res: unknown) => void,
    ) => {
      this._lazy = { transport, clientInfo, clientCapabilities, onInitialized };
    });

    /** Faithful mirror of AcpClient.ensureConnected — dedupes concurrent calls. */
    ensureConnected = vi.fn(async (): Promise<void> => {
      if (this._status === 'connected') return;
      if (!this._lazy) throw new Error('Not connected');
      if (this._lazyInitPromise) return this._lazyInitPromise;
      const { transport, clientInfo, clientCapabilities, onInitialized } = this._lazy;
      this._setStatus('connecting');
      this._lazyInitPromise = (async () => {
        try {
          await this.connect(transport);
          const res = await this.initialize(clientInfo, clientCapabilities);
          this._setStatus('connected');
          onInitialized?.(res);
        } catch (e) {
          this._lazyInitPromise = null;
          this._setStatus('error');
          throw e;
        }
      })();
      return this._lazyInitPromise;
    });

    _setStatus(s: string): void {
      this._status = s;
      for (const h of this.onStatusChangeHandlers) h(s);
    }

    get status(): string {
      return this._status;
    }

    onSessionUpdate(handler: SessionUpdateHandler) {
      this.onSessionUpdateHandlers.add(handler);
      return () => this.onSessionUpdateHandlers.delete(handler);
    }
    onStatusChange(handler: StatusHandler) {
      this.onStatusChangeHandlers.add(handler);
      return () => this.onStatusChangeHandlers.delete(handler);
    }

    constructor() {
      // Capture a view of this instance so tests can drive its handlers.
      captured.push({
        onSessionUpdateHandlers: this.onSessionUpdateHandlers,
        onStatusChangeHandlers: this.onStatusChangeHandlers,
        connect: this.connect,
        initialize: this.initialize,
        disconnect: this.disconnect,
        listSessions: this.listSessions,
        canListSessions: this.canListSessions,
        canResumeSession: this.canResumeSession,
        canLoadSession: this.canLoadSession,
        resumeSession: this.resumeSession,
        loadSession: this.loadSession,
        newSession: this.newSession,
        prompt: this.prompt,
        setPermissionHandler: this.setPermissionHandler,
        setExtMethodHandler: this.setExtMethodHandler,
        setExtNotificationHandler: this.setExtNotificationHandler,
        setLazyConnect: this.setLazyConnect,
        ensureConnected: this.ensureConnected,
        getStatus: () => this._status,
        agentInfo: this.agentInfo,
        capabilities: this.capabilities,
      });
    }
  }
  return { AcpClient: FakeAcpClient };
});

// Import AFTER the mock is registered.
import { createAcpProvider } from './provider';
import { acpStore } from './store/acpStore';
import { sessionStore } from './store/sessionStore';
import { agentNoticeStore } from './store/agentNoticeStore';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { ToolCallState } from './types';

// ---------------------------------------------------------------------------
// Helpers — ACP notification shape: { sessionId, update: { sessionUpdate, ... } }
// ---------------------------------------------------------------------------

const SID = 'sess-1';

function textBlock(text: string): ContentBlock {
  return { type: 'text', text, _meta: null, annotations: null };
}
function annotatedTextBlock(text: string) {
  return { type: 'text', text, _meta: null, annotations: { audience: ['assistant'] } };
}
function imageBlock() {
  return { type: 'image', data: 'AAAA', mimeType: 'image/png', _meta: null, annotations: null };
}

function emit(client: CapturedClient, update: Record<string, unknown>): void {
  for (const h of client.onSessionUpdateHandlers) h({ sessionId: SID, update });
}

function getMessages() {
  return sessionStore.getState().sessions.get(SID)?.messages ?? [];
}

/** Concatenated text of the content part of message[idx] (default first). */
function contentText(idx = 0): string {
  const msg = getMessages()[idx];
  if (!msg) return '';
  for (let i = msg.parts.length - 1; i >= 0; i--) {
    const part = msg.parts[i];
    if (part.type === 'content') {
      return (part.content as Array<{ text?: string }>).map((b) => b.text ?? '').join('');
    }
  }
  return '';
}

function resetStores(): void {
  acpStore.setState({
    agents: new Map(),
    workspaces: new Map(),
    activeSessionId: null,
    pendingAuth: null,
  });
  sessionStore.setState({ sessions: new Map() });
  agentNoticeStore.setState({ noticesBySession: new Map(), globalNotices: [] });
}

/** Build a provider with one agent and flush microtasks/timers until ready. */
async function makeProvider(): Promise<{ provider: ReturnType<typeof createAcpProvider>; client: CapturedClient }> {
  const provider = createAcpProvider({
    agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
  });
  // No workspace is seeded here, so registerAgent is synchronous and opens no
  // transport; just flush the microtask that flips `ready`.
  await vi.runAllTimersAsync();
  await Promise.resolve();
  await Promise.resolve();
  await vi.runAllTimersAsync();

  expect(captured.length).toBeGreaterThanOrEqual(1);
  return { provider, client: captured[0] };
}

beforeEach(() => {
  resetStores();
  captured.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Provider wiring (smoke)
// ---------------------------------------------------------------------------

describe('createAcpProvider — wiring', () => {
  it('registers the agent in the store and flips ready after init', async () => {
    const { provider } = await makeProvider();
    expect(acpStore.getState().agents.has('a1')).toBe(true);
    expect(provider.ready).toBe(true);
    provider.destroy();
  });

  it('getClient returns the connected client', async () => {
    const { provider } = await makeProvider();
    expect(provider.getClient('a1')).toBeDefined();
    expect(provider.getClient('nope')).toBeNull();
    provider.destroy();
  });

  it('subscribe fires when ready flips', async () => {
    const fn = vi.fn();
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    const unsub = provider.subscribe(fn);
    await vi.runAllTimersAsync();
    await Promise.resolve();
    expect(fn).toHaveBeenCalled();
    unsub();
    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// Lazy connect remains lazy without workspaces; server-known workspaces trigger
// ACP `session/list` so a fresh browser can recover server sessions.
// ---------------------------------------------------------------------------

describe('createAcpProvider — lazy connect', () => {
  it('registers the agent as disconnected and does NOT connect/initialize at construction', async () => {
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    await vi.runAllTimersAsync();
    await Promise.resolve();

    expect(captured).toHaveLength(1);
    const client = captured[0];
    expect(client.connect).not.toHaveBeenCalled();
    expect(client.initialize).not.toHaveBeenCalled();
    expect(client.setLazyConnect).toHaveBeenCalledTimes(1);

    const agent = acpStore.getState().agents.get('a1');
    expect(agent).toBeDefined();
    expect(agent!.status).toBe('disconnected');
    expect(agent!.agentInfo).toBeNull();
    expect(agent!.capabilities).toBeNull();
    expect(agent!.authMethods).toEqual([]);
    expect(client.getStatus()).toBe('disconnected');
    expect(provider.ready).toBe(true);
    provider.destroy();
  });

  it('connects + initializes exactly once on the first real operation, then populates the store', async () => {
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    await vi.runAllTimersAsync();
    const client = captured[0];
    expect(client.connect).not.toHaveBeenCalled();

    const clientProxy = provider.getClient('a1')!;
    await clientProxy.newSession('/w');
    await vi.runAllTimersAsync();

    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.initialize).toHaveBeenCalledTimes(1);

    const agent = acpStore.getState().agents.get('a1')!;
    expect(agent.status).toBe('connected');
    expect(agent.agentInfo).toEqual({ name: 'fake-agent', version: '1.0.0' });
    expect(agent.capabilities).toEqual({ sessionCapabilities: { list: true } });
    expect(agent.authMethods).toEqual([]);
    provider.destroy();
  });

  it('does NOT double-connect on concurrent first operations (one in-flight promise)', async () => {
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    await vi.runAllTimersAsync();
    const client = captured[0];
    const clientProxy = provider.getClient('a1')!;

    // Two concurrent first operations race before either resolves.
    const p1 = clientProxy.newSession('/w');
    const p2 = clientProxy.newSession('/w2');
    await Promise.all([p1, p2]);
    await vi.runAllTimersAsync();

    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.initialize).toHaveBeenCalledTimes(1);
    provider.destroy();
  });

  it('auto-connects and lists sessions when a workspace is added', async () => {
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    expect(provider.ready).toBe(true);

    const client = captured[0];
    expect(client.getStatus()).toBe('disconnected');

    acpStore.getState().addWorkspace('/w');
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.initialize).toHaveBeenCalledTimes(1);
    expect(client.listSessions).toHaveBeenCalledWith(undefined, '/w');
    provider.destroy();
  });

  it('auto-connects and lists sessions for workspaces seeded before provider construction', async () => {
    acpStore.getState().addWorkspace('/boot');

    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    const client = captured[0];
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.initialize).toHaveBeenCalledTimes(1);
    expect(client.listSessions).toHaveBeenCalledWith(undefined, '/boot');
    provider.destroy();
  });

  it('flips ready promptly (on the next microtask) without any I/O', async () => {
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    expect(provider.ready).toBe(false);
    await Promise.resolve();
    expect(provider.ready).toBe(true);
    expect(captured[0].connect).not.toHaveBeenCalled();
    provider.destroy();
  });

  it('addAgent also registers lazily (no transport until first op)', async () => {
    const provider = createAcpProvider({ agents: [] });
    await vi.runAllTimersAsync();
    await provider.addAgent({ id: 'a2', name: 'A2', transport: { type: 'http', url: 'http://y' } });
    await vi.runAllTimersAsync();

    expect(captured).toHaveLength(1);
    const client = captured[0];
    expect(client.connect).not.toHaveBeenCalled();
    expect(client.initialize).not.toHaveBeenCalled();
    expect(acpStore.getState().agents.get('a2')!.status).toBe('disconnected');

    await provider.getClient('a2')!.newSession('/w');
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.initialize).toHaveBeenCalledTimes(1);
    provider.destroy();
  });

  it('removeAgent disconnects the client and drops it from the registry', async () => {
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
    });
    await vi.runAllTimersAsync();
    const client = captured[0];
    expect(provider.getClient('a1')).not.toBeNull();

    await provider.removeAgent('a1');
    expect(client.disconnect).toHaveBeenCalledTimes(1);
    expect(provider.getClient('a1')).toBeNull();
    expect(acpStore.getState().agents.has('a1')).toBe(false);
    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// Chunk batching — the core behavior under test
// ---------------------------------------------------------------------------

describe('createAcpProvider — chunk batching', () => {
  it('buffers consecutive text chunks and flushes them as one merged message after the window', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('Hel'), messageId: 'm1' });
    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('lo'), messageId: 'm1' });

    // Within the 16ms window → nothing committed yet.
    expect(getMessages()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(16);

    expect(getMessages()).toHaveLength(1);
    expect(getMessages()[0].role).toBe('agent');
    expect(contentText(0)).toBe('Hello');
    provider.destroy();
  });

  it('flushes buffered text BEFORE applying a non-text block (ordering preserved)', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('Hel'), messageId: 'm1' });
    emit(client, { sessionUpdate: 'agent_message_chunk', content: imageBlock(), messageId: 'm1' });

    // Non-text block forces immediate flush of buffered text, then appends.
    expect(getMessages()).toHaveLength(1);
    const part = getMessages()[0].parts[0];
    expect(part.type).toBe('content');
    if (part.type === 'content') {
      expect(part.content[0]).toMatchObject({ type: 'text', text: 'Hel' });
      expect(part.content[1]).toMatchObject({ type: 'image' });
    }
    provider.destroy();
  });

  it('does NOT merge annotated text onto the previous plain text block', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('Hel'), messageId: 'm1' });
    // Annotated text is not a batchable text block → flush + direct append.
    emit(client, { sessionUpdate: 'agent_message_chunk', content: annotatedTextBlock('lo'), messageId: 'm1' });

    await vi.advanceTimersByTimeAsync(16);

    const part = getMessages()[0].parts[0];
    if (part.type === 'content') {
      expect(part.content).toHaveLength(2);
      expect(part.content[0]).toMatchObject({ type: 'text', text: 'Hel' });
      expect(part.content[1]).toMatchObject({ type: 'text', text: 'lo' });
    }
    provider.destroy();
  });

  it('flushes buffered text before a tool_call and upserts the tool call', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('thinking'), messageId: 'm1' });
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'Read file',
      status: 'in_progress',
      kind: 'read',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    });

    const msg = getMessages()[0];
    expect(msg.role).toBe('agent');
    const partTypes = msg.parts.map((p) => p.type);
    expect(partTypes).toContain('content');
    expect(partTypes).toContain('tool_calls');
    expect(contentText(0)).toBe('thinking');
    expect(sessionStore.getState().sessions.get(SID)!.pendingToolCalls.has('tc-1')).toBe(true);
    provider.destroy();
  });

  it('routes agent_message_chunk vs user_message_chunk to separate messages', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('agent says'), messageId: 'a1' });
    emit(client, { sessionUpdate: 'user_message_chunk', content: textBlock('user says'), messageId: 'u1' });

    await vi.advanceTimersByTimeAsync(16);

    const msgs = getMessages();
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe('agent');
    expect(msgs[1].role).toBe('user');
    provider.destroy();
  });

  it('routes agent_thought_chunk through appendThought', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_thought_chunk', content: textBlock('thin'), messageId: 'th1' });
    emit(client, { sessionUpdate: 'agent_thought_chunk', content: textBlock('king'), messageId: 'th1' });

    await vi.advanceTimersByTimeAsync(16);

    const part = getMessages()[0].parts[0];
    expect(part.type).toBe('thought');
    if (part.type === 'thought') {
      expect((part.thought as Array<{ text: string }>).map((b) => b.text).join('')).toBe('thinking');
    }
    provider.destroy();
  });

  it('isolates per-session buffers (another session’s tool call does not flush this session’s text)', async () => {
    const { provider, client } = await makeProvider();
    const SID2 = 'sess-2';

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('s1-text'), messageId: 'm1' });
    // Emit a tool_call on a DIFFERENT session.
    for (const h of client.onSessionUpdateHandlers) {
      h({
        sessionId: SID2,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-2',
          title: 'T',
          status: 'in_progress',
          content: [],
          locations: [],
          rawInput: null,
          rawOutput: null,
        },
      });
    }

    // Session 1’s buffer was not flushed by the other session’s tool call.
    expect(getMessages()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(16);
    expect(contentText(0)).toBe('s1-text');
    provider.destroy();
  });

  it('routes plan / usage_update / session_info_update / config_option_update / available_commands_update', async () => {
    const { provider, client } = await makeProvider();
    // ensureSession is called by the handler on the first update; but for the
    // non-message updates we attach the session to a workspace too so
    // session_info_update can be routed into acpStore.
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: SID, cwd: '/w', agentId: 'a1', loaded: true });

    emit(client, {
      sessionUpdate: 'plan',
      entries: [{ content: 'step', priority: 'high', status: 'pending' }],
    });
    expect(sessionStore.getState().sessions.get(SID)!.plan).toHaveLength(1);

    emit(client, { sessionUpdate: 'usage_update', size: 100, used: 50, _meta: null });
    expect(sessionStore.getState().sessions.get(SID)!.usage).toMatchObject({ size: 100, used: 50 });

    emit(client, { sessionUpdate: 'session_info_update', title: 'New Title', updatedAt: '2026-01-01' });
    expect(acpStore.getState().workspaces.get('/w')!.sessions.get(SID)!.title).toBe('New Title');

    emit(client, {
      sessionUpdate: 'config_option_update',
      configOptions: [{ id: 'model', type: 'select', name: 'Model', options: [] } as unknown as any],
    });
    expect(sessionStore.getState().sessions.get(SID)!.configOptions).toHaveLength(1);

    emit(client, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'plan', description: 'make a plan' }],
    });
    expect(sessionStore.getState().sessions.get(SID)!.availableCommands).toHaveLength(1);

    provider.destroy();
  });

  it('destroy() flushes pending buffered text so no data is lost', async () => {
    const { provider, client } = await makeProvider();

    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('unflushed'), messageId: 'm1' });
    expect(getMessages()).toHaveLength(0);

    provider.destroy();

    // Destroy flushes the pending batch even though the timer never fired.
    expect(getMessages()).toHaveLength(1);
    expect(contentText(0)).toBe('unflushed');
  });
});

// ---------------------------------------------------------------------------
// Reconnect reconciliation — on (re)connect, merge locally-known sessions with
// the live agent session list per workspace (full pagination, no fake success).
// ---------------------------------------------------------------------------
describe('createAcpProvider — reconnect reconciliation', () => {
  it('reconciles each known workspace via full-pagination list on connect', async () => {
    const { provider, client } = await makeProvider();
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: 'local', cwd: '/w', agentId: 'a1', loaded: false });

    // Simulate the agent connecting: the status hook lists sessions and
    // reconciles. A local session absent from the complete list is honestly
    // marked `expired` (retained, not deleted); the remote one is discovered.
    client.listSessions.mockResolvedValue({
      sessions: [{ sessionId: 'remote', cwd: '/w', title: 'Remote', updatedAt: null }],
      nextCursor: null,
    });
    for (const h of client.onStatusChangeHandlers) h('connected');
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    const ws = acpStore.getState().workspaces.get('/w')!;
    expect(ws.sessions.has('remote')).toBe(true);
    expect(ws.sessions.get('remote')!.status).toBe('unverified');
    expect(ws.sessions.get('local')!.status).toBe('expired');
    expect(client.listSessions).toHaveBeenCalledWith(undefined, '/w');
    provider.destroy();
  });

  it('preserves local shells as unverified when the list call fails (transient)', async () => {
    const { provider, client } = await makeProvider();
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: 'local', cwd: '/w', agentId: 'a1', loaded: false, status: 'loaded' });
    acpStore.getState().addSession({ id: 'shell', cwd: '/w', agentId: 'a1', loaded: false });

    client.listSessions.mockRejectedValue(new Error('agent unreachable'));
    for (const h of client.onStatusChangeHandlers) h('connected');
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    const ws = acpStore.getState().workspaces.get('/w')!;
    // Restored metadata with status='loaded' but loaded=false is not active and must be reverified.
    expect(ws.sessions.get('local')!.status).toBe('unverified');
    // Non-loaded shell preserved as unverified (NOT deleted, NOT expired).
    expect(ws.sessions.get('shell')!.status).toBe('unverified');
    expect(ws.sessions.has('shell')).toBe(true);
    provider.destroy();
  });
  it('recovers in-flight sessions with session/load so history is replayed after refresh', async () => {
    const { provider, client } = await makeProvider();
    client.capabilities.loadSession = true;
    client.capabilities.sessionCapabilities.resume = {};
    client.listSessions.mockResolvedValue({
      sessions: [{ sessionId: SID, cwd: '/w', title: 'Running', updatedAt: null }],
      nextCursor: null,
    });
    client.loadSession.mockImplementation(async () => {
      emit(client, {
        sessionUpdate: 'user_message_chunk',
        content: textBlock('restored question'),
        messageId: 'u-replay',
      });
      emit(client, {
        sessionUpdate: 'agent_message_chunk',
        content: textBlock('restored answer'),
        messageId: 'a-replay',
      });
      return { configOptions: null };
    });

    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({
      id: SID,
      cwd: '/w',
      agentId: 'a1',
      loaded: false,
      status: 'unverified',
      inFlightPrompt: [textBlock('restored question')],
    });
    sessionStore.getState().ensureSession(SID);
    sessionStore.getState().appendContent(SID, 'stale', 'user', textBlock('stale local-only message'));

    await client.ensureConnected();
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(20);

    expect(client.loadSession).toHaveBeenCalledWith(SID, '/w');
    expect(client.resumeSession).not.toHaveBeenCalled();
    const messages = sessionStore.getState().sessions.get(SID)!.messages;
    expect(messages.map((m) => m.id)).toEqual(['u-replay', 'a-replay']);
    expect(contentText(0)).toBe('restored question');
    expect(contentText(1)).toBe('restored answer');
    expect(sessionStore.getState().sessions.get(SID)!.isStreaming).toBe(true);

    provider.destroy();
  });

  it('falls back to session/resume for in-flight recovery only when load is unsupported', async () => {
    const { provider, client } = await makeProvider();
    client.capabilities.sessionCapabilities.resume = {};
    client.listSessions.mockResolvedValue({
      sessions: [{ sessionId: SID, cwd: '/w', title: 'Running', updatedAt: null }],
      nextCursor: null,
    });
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({
      id: SID,
      cwd: '/w',
      agentId: 'a1',
      loaded: false,
      status: 'unverified',
      inFlightPrompt: [textBlock('still running')],
    });

    await client.ensureConnected();
    await Promise.resolve();
    await Promise.resolve();

    expect(client.loadSession).not.toHaveBeenCalled();
    expect(client.resumeSession).toHaveBeenCalledWith(SID, '/w');

    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// Permission requests — backend-originated requests must stay connected to
// provider state (dialog renders) and never be silently dropped.
// ---------------------------------------------------------------------------
describe('createAcpProvider — permission requests', () => {
  function getPermissionHandler(client: CapturedClient) {
    return (client.setPermissionHandler as ReturnType<typeof vi.fn>).mock.calls[0][0] as (
      req: any,
    ) => Promise<unknown>;
  }

  const permissionReq = {
    sessionId: 'perm-sess',
    toolCall: {
      toolCallId: 'tc-1',
      title: 'Run command',
      status: 'in_progress',
      kind: 'read',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    },
    options: [{ optionId: 'allow', name: 'Allow' }],
  };

  it('routes a request to the owning session and updates provider state', async () => {
    const { provider, client } = await makeProvider();
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: 'perm-sess', cwd: '/w', agentId: 'a1', loaded: true });

    const handler = getPermissionHandler(client);
    const pending = handler(permissionReq);

    // Dialog can render (sessionStore) and provider state is flagged.
    expect(sessionStore.getState().sessions.get('perm-sess')!.pendingPermissions).toHaveLength(1);
    expect(
      acpStore.getState().workspaces.get('/w')!.sessions.get('perm-sess')!.hasPendingPermission,
    ).toBe(true);

    // Resolving clears the provider-state flag.
    sessionStore.getState().sessions.get('perm-sess')!.pendingPermissions[0].resolve('allow');
    await pending;
    expect(
      acpStore.getState().workspaces.get('/w')!.sessions.get('perm-sess')!.hasPendingPermission,
    ).toBe(false);
    provider.destroy();
  });

  it('does not silently drop permission requests for unknown sessions', async () => {
    const { provider, client } = await makeProvider();
    const handler = getPermissionHandler(client);
    handler({ ...permissionReq, sessionId: 'totally-unknown' });

    // Surfaced (not dropped) so a dialog can still render.
    expect(sessionStore.getState().sessions.get('totally-unknown')!.pendingPermissions).toHaveLength(1);
    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// sourceToolName round-trip — the provider bridges ACP update `_meta.gjcToolName`
// / `gjcToolKind` onto the typed `sourceToolName` / `sourceToolKind` fields in
// both the `tool_call` upsert and the `tool_call_update` copy path, and an update
// without `_meta` preserves the existing values. Subagent detection is keyed on
// the typed field, never on the title.
// ---------------------------------------------------------------------------
describe('createAcpProvider — sourceToolName round-trip', () => {
  function pendingToolCall(id: string) {
    return sessionStore.getState().sessions.get(SID)!.pendingToolCalls.get(id);
  }
  function embeddedToolCall(id: string): ToolCallState | undefined {
    for (const m of getMessages()) {
      for (const part of m.parts) {
        if (part.type === 'tool_calls') {
          const found = part.toolCalls.find((t) => t.toolCallId === id);
          if (found) return found;
        }
      }
    }
    return undefined;
  }

  it('bridges _meta.gjcToolName/gjcToolKind onto typed fields on tool_call upsert', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-src',
      title: 'Run task',
      status: 'in_progress',
      kind: 'execute',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
      _meta: { gjcToolName: 'task', gjcToolKind: 'subagent' },
    });

    const tc = pendingToolCall('tc-src')!;
    expect(tc.sourceToolName).toBe('task');
    expect(tc.sourceToolKind).toBe('subagent');
    // Also reflected on the message-embedded tool call.
    expect(embeddedToolCall('tc-src')?.sourceToolName).toBe('task');
    provider.destroy();
  });

  it('preserves sourceToolName across a tool_call_update without _meta', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-src',
      title: 'Run task',
      status: 'in_progress',
      kind: 'execute',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
      _meta: { gjcToolName: 'task' },
    });
    // Update status only — no _meta. sourceToolName must survive.
    emit(client, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-src',
      status: 'completed',
      rawOutput: 'done',
    });

    const tc = pendingToolCall('tc-src')!;
    expect(tc.status).toBe('completed');
    expect(tc.sourceToolName).toBe('task');
    expect(embeddedToolCall('tc-src')?.sourceToolName).toBe('task');
    provider.destroy();
  });

  it('overwrites sourceToolName when a tool_call_update carries a new _meta', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-src',
      title: 'Run task',
      status: 'in_progress',
      kind: 'execute',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
      _meta: { gjcToolName: 'task' },
    });
    emit(client, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-src',
      status: 'in_progress',
      _meta: { gjcToolName: 'bash' },
    });

    expect(pendingToolCall('tc-src')!.sourceToolName).toBe('bash');
    provider.destroy();
  });

  it('leaves sourceToolName unset when the tool_call carries no _meta', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-plain',
      title: 'Read file',
      status: 'in_progress',
      kind: 'read',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    });

    const tc = pendingToolCall('tc-plain')!;
    expect(tc.sourceToolName).toBeUndefined();
    provider.destroy();
  });

  it('forwards ext notifications to the host handler (composed dispatch never swallows)', async () => {
    const hostNotifications: Array<{ method: string; params: Record<string, unknown> }> = [];
    const provider = createAcpProvider({
      agents: [{ id: 'a1', name: 'A1', transport: { type: 'http', url: 'http://x' } }],
      onExtNotification: (method, params) => {
        hostNotifications.push({ method, params });
      },
    });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    const client = captured[0];
    const handler = (client.setExtNotificationHandler as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as (method: string, params: Record<string, unknown>) => void;

    handler('gjc/notice', { sessionId: SID, hello: 'world' });
    handler('something/else', { a: 1 });

    // Host receives BOTH the gjc/* notification and the unrelated one.
    expect(hostNotifications).toEqual([
      { method: 'gjc/notice', params: { sessionId: SID, hello: 'world' } },
      { method: 'something/else', params: { a: 1 } },
    ]);

    expect(agentNoticeStore.getState().noticesBySession.get(SID)).toMatchObject([
      {
        method: 'gjc/notice',
        kind: 'notice',
        sessionId: SID,
        params: { sessionId: SID, hello: 'world' },
      },
    ]);
    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// GJC timestamp ingestion — _meta.gjcTimestampMs is threaded onto newly-created
// message timestamps (additive; Date.now() fallback for non-GJC agents), and
// never regresses an existing message's timestamp mid-stream.
// ---------------------------------------------------------------------------
describe('createAcpProvider — GJC timestamp ingestion', () => {
  it('threads _meta.gjcTimestampMs onto a newly created message', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'agent_message_chunk',
      content: textBlock('hi'),
      messageId: 'm1',
      _meta: { gjcTimestampMs: 1700000000000 },
    });
    await vi.advanceTimersByTimeAsync(16);
    expect(getMessages()[0].timestamp).toBe(1700000000000);
    provider.destroy();
  });

  it('threads gjcTimestampMs onto a tool_call-created agent message', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc1',
      title: 'T',
      status: 'in_progress',
      kind: 'read',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
      _meta: { gjcTimestampMs: 555 },
    });
    expect(getMessages()[0].timestamp).toBe(555);
    provider.destroy();
  });

  it('threads gjcTimestampMs onto a plan message', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'plan',
      entries: [{ content: 'step', priority: 'high', status: 'pending' }],
      _meta: { gjcTimestampMs: 4242 },
    });
    expect(getMessages()[0].timestamp).toBe(4242);
    provider.destroy();
  });

  it('falls back to Date.now() when _meta.gjcTimestampMs is absent', async () => {
    const { provider, client } = await makeProvider();
    const before = Date.now();
    emit(client, { sessionUpdate: 'agent_message_chunk', content: textBlock('hi'), messageId: 'm1' });
    await vi.advanceTimersByTimeAsync(16);
    const ts = getMessages()[0].timestamp;
    expect(ts).toBeGreaterThanOrEqual(before);
    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// Terminal tool cleanup — a normal terminal (`_meta.running=false`) completes
// active tools; a transport disconnect fails them and clears streaming/in-flight.
// ---------------------------------------------------------------------------
describe('createAcpProvider — active tool terminal cleanup', () => {
  it('completes still-active tool calls on a terminal _meta.running=false', async () => {
    const { provider, client } = await makeProvider();
    emit(client, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc1',
      title: 'T',
      status: 'in_progress',
      kind: 'read',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    });
    expect(sessionStore.getState().sessions.get(SID)!.pendingToolCalls.get('tc1')!.status).toBe('in_progress');

    // A terminal `_meta.running=false` finalizes the active tool as completed.
    emit(client, {
      sessionUpdate: 'agent_message_chunk',
      content: textBlock('done'),
      messageId: 'm1',
      _meta: { running: false },
    });
    expect(sessionStore.getState().sessions.get(SID)!.pendingToolCalls.get('tc1')!.status).toBe('completed');
    expect(sessionStore.getState().sessions.get(SID)!.isStreaming).toBe(false);
    provider.destroy();
  });

  it('fails still-active tool calls and clears streaming/in-flight on agent disconnect', async () => {
    const { provider, client } = await makeProvider();
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: SID, cwd: '/w', agentId: 'a1', loaded: true, status: 'loaded' });
    acpStore.getState().updateSession(SID, { inFlightPrompt: [textBlock('running')] });
    sessionStore.getState().ensureSession(SID);
    sessionStore.getState().upsertToolCall(SID, {
      toolCallId: 'tc1',
      title: 'T',
      status: 'in_progress',
      kind: 'read',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    });
    sessionStore.getState().setIsStreaming(SID, true);

    for (const h of client.onStatusChangeHandlers) h('disconnected');

    const data = sessionStore.getState().sessions.get(SID)!;
    expect(data.pendingToolCalls.get('tc1')!.status).toBe('failed');
    expect(data.isStreaming).toBe(false);
    expect(acpStore.getState().workspaces.get('/w')!.sessions.get(SID)!.inFlightPrompt).toBeUndefined();
    provider.destroy();
  });
});

// ---------------------------------------------------------------------------
// Reconnect restore epoch / backoff / dedupe — restores are driven only by
// connect/reconnect and workspace hydration, never by arbitrary store mutations,
// and a flapping transport defers restore via exponential backoff.
// ---------------------------------------------------------------------------
describe('createAcpProvider — reconnect restore epoch/backoff/dedupe', () => {
  it('does NOT restore on arbitrary store mutations (no churn from UI effects)', async () => {
    const { provider, client } = await makeProvider();
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: SID, cwd: '/w', agentId: 'a1', loaded: true, status: 'loaded' });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();

    const before = client.listSessions.mock.calls.length;
    // Arbitrary store mutations (e.g. UI-driven session meta updates) must NOT
    // trigger another reconcile/restore pass from the core side.
    acpStore.getState().updateSession(SID, { title: 'updated by UI' });
    acpStore.getState().updateSession(SID, { title: 'again' });
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();
    expect(client.listSessions.mock.calls.length).toBe(before);
    provider.destroy();
  });

  it('defers restore on a rapid reconnect via exponential backoff', async () => {
    const { provider, client } = await makeProvider();
    client.capabilities.loadSession = true;
    acpStore.getState().addWorkspace('/w');
    acpStore.getState().addSession({ id: SID, cwd: '/w', agentId: 'a1', loaded: true, status: 'loaded' });
    client.listSessions.mockResolvedValue({
      sessions: [{ sessionId: SID, cwd: '/w', title: 't', updatedAt: null }],
      nextCursor: null,
    });

    // Let the workspace-hydration connect + first restore settle.
    await vi.runAllTimersAsync();
    await Promise.resolve();
    await Promise.resolve();
    const baselineLoads = client.loadSession.mock.calls.length;
    expect(baselineLoads).toBeGreaterThan(0);

    // Disconnect arms backoff (attempts -> 1) and fails active tools.
    for (const h of client.onStatusChangeHandlers) h('disconnected');
    // Rapid reconnect: restore is deferred by the base backoff window (1000ms),
    // so loadSession must NOT have run again yet. Only flush microtasks — do NOT
    // advance the timer, which would fire the deferred restore prematurely.
    for (const h of client.onStatusChangeHandlers) h('connected');
    await Promise.resolve();
    await Promise.resolve();
    expect(client.loadSession.mock.calls.length).toBe(baselineLoads);

    // After the backoff window elapses, the deferred restore runs once.
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(client.loadSession.mock.calls.length).toBeGreaterThan(baselineLoads);
    provider.destroy();
  });
});
