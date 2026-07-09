import {
  ClientSideConnection,
  type Agent,
  type Client,
  type SessionNotification,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type PromptRequest,
  type PromptResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type CancelNotification,
  type ClientCapabilities,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type DeleteSessionRequest,
  type DeleteSessionResponse,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type AuthenticateRequest,
  type AuthenticateResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type AuthMethod,
} from '@agentclientprotocol/sdk';
import type { AgentCapabilities } from '@agentclientprotocol/sdk';
import { StdioTransport, HttpTransport, WebSocketTransport } from '../transport';
import type { AcpTransport } from '../transport';
import type { ConnectionStatus, Implementation, TransportConfig } from '../types';

export type SessionUpdateHandler = (update: SessionNotification) => void;
export type PermissionHandler = (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
export type ExtMethodHandler = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
export type ExtNotificationHandler = (method: string, params: Record<string, unknown>) => void;

function createTransport(config: TransportConfig): AcpTransport {
  switch (config.type) {
    case 'stdio':
      return new StdioTransport({ command: config.command, args: config.args, env: config.env });
    case 'http':
      return new HttpTransport({ url: config.url, headers: config.headers });
    case 'websocket':
      return new WebSocketTransport({ url: config.url });
    case 'custom':
      return config.transport;
    default:
      throw new Error(`Unsupported transport type: ${(config as TransportConfig).type}`);
  }
}

export class AcpClient {
  private connection: ClientSideConnection | null = null;
  private transport: AcpTransport | null = null;
  private _transportConfig: TransportConfig | null = null;
  private _status: ConnectionStatus = 'disconnected';
  private _agentInfo: Implementation | null = null;
  private _capabilities: AgentCapabilities | null = null;
  private _authMethods: AuthMethod[] = [];
  private _clientInfo: Implementation | undefined = undefined;
  private _clientCapabilities: ClientCapabilities | undefined = undefined;

  private sessionUpdateHandlers = new Set<SessionUpdateHandler>();
  private permissionHandler: PermissionHandler | null = null;
  private extMethodHandler: ExtMethodHandler | null = null;
  private extNotificationHandler: ExtNotificationHandler | null = null;
  private statusHandlers = new Set<(status: ConnectionStatus) => void>();
  private closeHandlers = new Set<() => void>();

  // --- Lazy (on-demand) connect/initialize ---
  // When a lazy config is set, merely registering the agent (via the provider)
  // does NOT open any transport. The first real client operation calls
  // ensureConnected(), which connect()s + initialize()s exactly once; concurrent
  // first operations share a single in-flight promise per client.
  private _lazyConfig: {
    transport: TransportConfig;
    clientInfo?: Implementation;
    clientCapabilities?: ClientCapabilities;
  } | null = null;
  private _lazyInitPromise: Promise<void> | null = null;
  private _onInitialized: ((res: InitializeResponse) => void) | null = null;

  get status(): ConnectionStatus {
    return this._status;
  }

  get agentInfo(): Implementation | null {
    return this._agentInfo;
  }

  get capabilities(): AgentCapabilities | null {
    return this._capabilities;
  }

  /** Authentication methods advertised by the agent at initialize (empty until connected). */
  get authMethods(): AuthMethod[] {
    return this._authMethods;
  }

  // -------------------------------------------------------------------------
  // Capability probes.
  //
  // These read the capabilities negotiated during `initialize` and are safe to
  // call before/without a connection — they return `false` when capabilities
  // are unknown. The gating rule for each ACP primitive follows the spec:
  //   - session/load  → top-level `loadSession`
  //   - session/list  → `sessionCapabilities.list`
  //   - session/resume→ `sessionCapabilities.resume`
  //   - session/close → `sessionCapabilities.close`
  //   - session/delete→ `sessionCapabilities.delete`
  //   - session/fork  → `sessionCapabilities.fork` (UNSTABLE)
  //   - authenticate  → gated by advertised `authMethods` (no separate cap)
  // Redo / undo / steer are NOT ACP primitives and are intentionally absent.
  // -------------------------------------------------------------------------

  /** Whether the agent advertises `session/load` (`loadSession` capability). */
  canLoadSession(): boolean {
    return !!this._capabilities?.loadSession;
  }

  /** Whether the agent advertises `session/list`. */
  canListSessions(): boolean {
    return !!this._capabilities?.sessionCapabilities?.list;
  }

  /** Whether the agent advertises `session/resume`. */
  canResumeSession(): boolean {
    return !!this._capabilities?.sessionCapabilities?.resume;
  }

  /** Whether the agent advertises `session/close`. */
  canCloseSession(): boolean {
    return !!this._capabilities?.sessionCapabilities?.close;
  }

  /** Whether the agent advertises `session/delete`. */
  canDeleteSession(): boolean {
    return !!this._capabilities?.sessionCapabilities?.delete;
  }

  /** Whether the agent advertises `session/fork` (UNSTABLE). */
  canForkSession(): boolean {
    return !!this._capabilities?.sessionCapabilities?.fork;
  }

  /**
   * Whether `authenticate` is usable. Authenticate has no dedicated capability;
   * it is gated by the auth methods advertised at initialize. Pass a
   * `methodId` to also require that specific method to be advertised.
   */
  canAuthenticate(methodId?: string): boolean {
    if (this._authMethods.length === 0) return false;
    if (methodId) return this._authMethods.some((m) => m.id === methodId);
    return true;
  }

  /**
   * Whether `session/setConfigOption` is usable. It has no dedicated capability
   * in the spec (it is a baseline session method), so this is `true` once
   * capabilities have been negotiated.
   */
  canSetSessionConfigOption(): boolean {
    return this._capabilities != null;
  }

  get signal(): AbortSignal | undefined {
    return this.connection?.signal;
  }

  private setStatus(status: ConnectionStatus): void {
    // Only fire on an actual transition. A single transport close reaches this
    // via BOTH `transport.onClose` and the `connection.closed` promise (and an
    // explicit disconnect() may race a transport close); without this guard the
    // provider would observe redundant 'disconnected' events and double-count
    // reconnect backoff / re-run terminal tool cleanup.
    if (this._status === status) return;
    this._status = status;
    for (const h of this.statusHandlers) h(status);
  }

  onStatusChange(handler: (status: ConnectionStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onClose(handler: () => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  onSessionUpdate(handler: SessionUpdateHandler): () => void {
    this.sessionUpdateHandlers.add(handler);
    return () => this.sessionUpdateHandlers.delete(handler);
  }

  setPermissionHandler(handler: PermissionHandler): void {
    this.permissionHandler = handler;
  }

  setExtMethodHandler(handler: ExtMethodHandler): void {
    this.extMethodHandler = handler;
  }

  setExtNotificationHandler(handler: ExtNotificationHandler): void {
    this.extNotificationHandler = handler;
  }

  /**
   * Configure lazy (on-demand) connect + initialize. Storing a lazy config
   * does NOT open any transport; the first operation needing a connection
   * triggers `ensureConnected()`, which connect()s + initialize()s exactly
   * once. The optional `onInitialized` hook runs after a successful
   * initialize so callers (the provider) can populate status/info/caps/auth.
   */
  setLazyConnect(
    transport: TransportConfig,
    clientInfo?: Implementation,
    clientCapabilities?: ClientCapabilities,
    onInitialized?: (res: InitializeResponse) => void,
  ): void {
    this._lazyConfig = { transport, clientInfo, clientCapabilities };
    this._onInitialized = onInitialized ?? null;
  }

  /**
   * Connect + initialize on demand, deduping concurrent first operations so
   * they share one in-flight promise per client. Throws if no lazy config was
   * set and the client is not already connected (mirrors the old guard).
   */
  async ensureConnected(): Promise<void> {
    if (this._status === 'connected' && this.connection) {
      return;
    }
    if (!this._lazyConfig) {
      throw new Error('Not connected');
    }
    if (this._lazyInitPromise) {
      return this._lazyInitPromise;
    }
    const { transport, clientInfo, clientCapabilities } = this._lazyConfig;
    this._lazyInitPromise = (async () => {
      await this.connect(transport);
      const res = await this.initialize(clientInfo, clientCapabilities);
      this._onInitialized?.(res);
    })();
    try {
      await this._lazyInitPromise;
    } finally {
      // Keep the promise only while it is actively deduping concurrent first
      // operations. After success or failure, future calls should re-check the
      // current connection/status and reconnect if the transport was closed.
      this._lazyInitPromise = null;
    }
  }

  async connect(config: TransportConfig): Promise<void> {
    if (this._status === 'connecting') {
      return;
    }
    if (this.transport || this.connection) {
      this.disconnect();
    }
    this._transportConfig = config;
    this.transport = createTransport(config);
    const activeTransport = this.transport;
    this.setStatus('connecting');

    this.transport.onClose?.(() => {
      if (this.transport !== activeTransport) return;
      this.setStatus('disconnected');
    });

    this.transport.onError?.((_err) => {
      if (this.transport !== activeTransport) return;
      this.setStatus('error');
    });

    let stream: Awaited<ReturnType<AcpTransport['connect']>>;
    try {
      stream = await this.transport.connect();
    } catch (err) {
      this.setStatus('error');
      this.transport = null;
      throw err;
    }

    const client: Client = {
      sessionUpdate: (params: SessionNotification) => {
        for (const h of this.sessionUpdateHandlers) h(params);
        return Promise.resolve();
      },
      requestPermission: (params: RequestPermissionRequest) => {
        if (this.permissionHandler) {
          return this.permissionHandler(params);
        }
        return Promise.resolve({
          outcome: { outcome: 'selected', optionId: params.options[0]?.optionId ?? '' },
        });
      },
      extMethod: (method: string, params: Record<string, unknown>) => {
        if (this.extMethodHandler) {
          return this.extMethodHandler(method, params);
        }
        return Promise.reject(new Error(`extension method ${method} not supported`));
      },
      extNotification: (method: string, params: Record<string, unknown>) => {
        if (this.extNotificationHandler) {
          this.extNotificationHandler(method, params);
        }
        return Promise.resolve();
      },
    };

    const activeConnection = new ClientSideConnection(
      (_agent: Agent) => client,
      stream,
    );
    this.connection = activeConnection;

    const handleConnectionClosed = () => {
      if (this.connection !== activeConnection) return;
      this.setStatus('disconnected');
      for (const h of this.closeHandlers) h();
      this.closeHandlers.clear();
    };

    activeConnection.closed.then(handleConnectionClosed).catch(handleConnectionClosed);
  }

  async initialize(clientInfo?: Implementation, clientCapabilities?: ClientCapabilities): Promise<InitializeResponse> {
    if (!this.connection) throw new Error('Not connected');

    this._clientInfo = clientInfo;
    this._clientCapabilities = clientCapabilities;

    const req: InitializeRequest = {
      protocolVersion: 1,
      clientInfo: clientInfo ?? null,
      clientCapabilities: clientCapabilities ?? undefined,
    };

    const res = await this.connection.initialize(req);
    this._agentInfo = res.agentInfo ?? null;
    this._capabilities = res.agentCapabilities ?? null;
    this._authMethods = res.authMethods ?? [];
    this.setStatus('connected');
    return res;
  }

  async newSession(cwd: string, mcpServers: NewSessionRequest['mcpServers'] = []): Promise<NewSessionResponse> {
    await this.ensureConnected();
    return this.connection!.newSession({ cwd, mcpServers });
  }

  async forkSession(sessionId: string, cwd: string, mcpServers: ForkSessionRequest['mcpServers'] = []): Promise<ForkSessionResponse> {
    await this.ensureConnected();
    if (!this.canForkSession()) {
      throw new Error('session/fork is not supported by this agent');
    }
    return this.connection!.unstable_forkSession({ sessionId, cwd, mcpServers });
  }

  async prompt(sessionId: string, prompt: PromptRequest['prompt']): Promise<PromptResponse> {
    await this.ensureConnected();
    return this.connection!.prompt({ sessionId, prompt });
  }

  async cancel(sessionId: string): Promise<void> {
    await this.ensureConnected();
    const params: CancelNotification = { sessionId };
    await this.connection!.cancel(params);
  }

  async listSessions(cursor?: string, cwd?: string): Promise<ListSessionsResponse> {
    await this.ensureConnected();
    if (!this.canListSessions()) {
      throw new Error('session/list is not supported by this agent');
    }
    const params: ListSessionsRequest = {};
    if (cursor) params.cursor = cursor;
    if (cwd) params.cwd = cwd;
    return this.connection!.listSessions(params);
  }

  async loadSession(sessionId: string, cwd: string, mcpServers: LoadSessionRequest['mcpServers'] = []): Promise<LoadSessionResponse> {
    await this.ensureConnected();
    if (!this.canLoadSession()) {
      throw new Error('session/load is not supported by this agent');
    }
    return this.connection!.loadSession({ sessionId, cwd, mcpServers });
  }

  /**
   * Resume an existing session without replaying message history
   * (`session/resume`). Only available when the agent advertises
   * `sessionCapabilities.resume`; otherwise throws a clear, capability-safe
   * error rather than calling an unsupported method. Resume is preferred over
   * load for reconnection when history is already held client-side.
   */
  async resumeSession(sessionId: string, cwd: string, mcpServers: ResumeSessionRequest['mcpServers'] = []): Promise<ResumeSessionResponse> {
    await this.ensureConnected();
    if (!this.canResumeSession()) {
      throw new Error('session/resume is not supported by this agent');
    }
    return this.connection!.resumeSession({ sessionId, cwd, mcpServers });
  }

  async setSessionConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<SetSessionConfigOptionResponse> {
    await this.ensureConnected();
    const params: SetSessionConfigOptionRequest = { sessionId, configId } as SetSessionConfigOptionRequest;
    if (typeof value === 'boolean') {
      (params as Record<string, unknown>).type = 'boolean';
      (params as Record<string, unknown>).value = value;
    } else {
      (params as Record<string, unknown>).value = value;
    }
    return this.connection!.setSessionConfigOption(params);
  }

  async closeSession(sessionId: string): Promise<CloseSessionResponse> {
    await this.ensureConnected();
    if (!this.canCloseSession()) {
      throw new Error('session/close is not supported by this agent');
    }
    const params: CloseSessionRequest = { sessionId };
    return this.connection!.closeSession(params);
  }

  async deleteSession(sessionId: string): Promise<DeleteSessionResponse> {
    await this.ensureConnected();
    if (!this.canDeleteSession()) {
      throw new Error('session/delete is not supported by this agent');
    }
    const params: DeleteSessionRequest = { sessionId };
    return this.connection!.deleteSession(params);
  }

  async authenticate(methodId: string): Promise<AuthenticateResponse> {
    await this.ensureConnected();
    if (!this.canAuthenticate(methodId)) {
      throw new Error(
        this._authMethods.length === 0
          ? 'authenticate is not available: agent advertised no auth methods'
          : `authenticate method "${methodId}" is not advertised by this agent`,
      );
    }
    const params: AuthenticateRequest = { methodId };
    return this.connection!.authenticate(params);
  }

  async extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.ensureConnected();
    return this.connection!.extMethod(method, params);
  }

  async extNotification(method: string, params: Record<string, unknown>): Promise<void> {
    await this.ensureConnected();
    return this.connection!.extNotification(method, params);
  }

  disconnect(): void {
    this.transport?.disconnect();
    this.connection = null;
    this.transport = null;
    // Explicit disconnects and browser-side WebSocket closes can clear the
    // active connection before the transport close callback runs. Mark the
    // client disconnected synchronously so active-session reconnect effects do
    // not wait forever on a stale "connected"/"connecting" status.
    this.setStatus('disconnected');
    // Drop any in-flight lazy promise so a later ensureConnected() can retry
    // against a fresh transport after an explicit disconnect/reconnect.
    this._lazyInitPromise = null;
  }

  async reconnectWithEnv(additionalEnv: Record<string, string>): Promise<InitializeResponse> {
    if (!this._transportConfig) throw new Error('Not connected');
    this.disconnect();
    // Reset status so connect() allows reconnection
    this._status = 'disconnected';

    // Merge additional env vars into transport config
    const config = { ...this._transportConfig };
    if (config.type === 'stdio') {
      config.env = { ...config.env, ...additionalEnv };
    }
    this._transportConfig = config;
    if (this._lazyConfig) {
      this._lazyConfig = { ...this._lazyConfig, transport: config };
    }

    await this.connect(config);
    const res = await this.initialize(this._clientInfo, this._clientCapabilities);
    this._onInitialized?.(res);
    return res;
  }
}
