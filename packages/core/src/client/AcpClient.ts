import {
  client,
  methods,
  type ClientConnection,
  type ClientContext,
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
  type AgentCapabilities,
} from '@agentclientprotocol/sdk';
import { StdioTransport, HttpTransport, WebSocketTransport } from '../transport';
import type { AcpTransport } from '../transport';
import type { ConnectionStatus, Implementation, TransportConfig } from '../types';
import type { Skill } from '../store/skillStore';

export type SessionUpdateHandler = (update: SessionNotification) => void;
export type PermissionHandler = (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;

/**
 * A skill entry already normalized to the core `Skill` shape, paired with the
 * source workspace root it was reported for (when the agent returns a
 * per-cwd grouped response).
 */
interface NormalizedSkillEntry {
  cwd?: string;
  skill: Skill;
}

/**
 * Pull skills out of an arbitrary `_acp/skills/list` response, preserving the
 * source `cwd` when the agent returns a per-workspace grouped result.
 *
 * Supported response shapes (most-specific first):
 *  1. Per-cwd grouped array: `[{ cwd: "/a", skills: [...] }, ...]` — emitted
 *     when `listSkills(cwds)` is called with one or more workspaces. Each
 *     skill is tagged with its entry's `cwd`.
 *  2. Bare flat array: `[skill, skill, ...]` (no `cwd` context).
 *  3. Enveloped: `{ skills: [...] }` or `{ data: [...] }`.
 *
 * Elements that are not skill records are dropped. Unknown fields are
 * tolerated by `normalizeSkill`.
 */
function extractSkillEntries(res: unknown): NormalizedSkillEntry[] {
  const arr = Array.isArray(res)
    ? res
    : Array.isArray((res as Record<string, unknown> | null | undefined)?.skills)
      ? (res as Record<string, unknown>).skills as unknown[]
      : Array.isArray((res as Record<string, unknown> | null | undefined)?.data)
        ? (res as Record<string, unknown>).data as unknown[]
        : [];

  const entries: NormalizedSkillEntry[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    // Per-cwd grouped entry: `{ cwd, skills: [...] }`. Detect by a `skills`
    // array (and a stringish `cwd`); the inner array is the real skill list.
    const inner = Array.isArray(rec.skills) ? rec.skills as unknown[] : null;
    if (inner) {
      const cwd = typeof rec.cwd === 'string' ? rec.cwd : undefined;
      for (const s of inner) {
        if (!s || typeof s !== 'object') continue;
        entries.push({ cwd, skill: normalizeSkill(s as Record<string, unknown>) });
      }
    } else {
      entries.push({ cwd: undefined, skill: normalizeSkill(rec) });
    }
  }
  return entries;
}

/**
 * Map an agent-provided skill record onto the core `Skill` shape. Accepts a few
 * common field aliases (`name`/`title`, `description`/`desc`) and tolerates
 * missing fields — only `id`/`name` are required on the output.
 */
function normalizeSkill(raw: Record<string, unknown>): Skill {
  const id = String(raw.id ?? raw.skillId ?? raw.name ?? '');
  const name = String(raw.name ?? raw.title ?? id);
  const description =
    raw.description != null ? String(raw.description)
      : raw.desc != null ? String(raw.desc)
        : undefined;
  const group = raw.group != null ? String(raw.group) : raw.source != null ? String(raw.source) : undefined;
  const iconName = raw.iconName != null ? String(raw.iconName) : raw.icon != null ? String(raw.icon) : undefined;
  const disabled = typeof raw.disabled === 'boolean' ? raw.disabled : undefined;
  const skill: Skill = { id, name };
  if (description !== undefined) skill.description = description;
  if (group !== undefined) skill.group = group;
  if (iconName !== undefined) skill.iconName = iconName;
  if (disabled !== undefined) skill.disabled = disabled;
  return skill;
}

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
  private connection: ClientConnection | null = null;
  private context: ClientContext | null = null;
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

    // Build the client app and register the built-in agent→client handlers
    // BEFORE connecting (the app-builder API requires handlers up front). The
    // permission handler delegates to a run-time-replaceable field, so callers
    // can still setPermissionHandler after connect().
    const app = client({ name: 'acp-components-client' })
      .onNotification(methods.client.session.update, (ctx) => {
        for (const h of this.sessionUpdateHandlers) h(ctx.params);
      })
      .onRequest(methods.client.session.requestPermission, (ctx) => this.handlePermission(ctx.params));

    const activeConnection = app.connect(stream);
    this.connection = activeConnection;
    this.context = this.connection.agent;

    const handleConnectionClosed = () => {
      if (this.connection !== activeConnection) return;
      this.setStatus('disconnected');
      for (const h of this.closeHandlers) h();
      this.closeHandlers.clear();
    };

    activeConnection.closed.then(handleConnectionClosed).catch(handleConnectionClosed);
  }

  /**
   * Resolve a `session/request_permission` request. Delegates to the
   * permission handler if set; otherwise auto-selects the first option
   * (preserving the legacy behaviour).
   */
  private async handlePermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    if (this.permissionHandler) {
      return this.permissionHandler(params);
    }
    return {
      outcome: { outcome: 'selected', optionId: params.options[0]?.optionId ?? '' },
    };
  }

  async initialize(clientInfo?: Implementation, clientCapabilities?: ClientCapabilities): Promise<InitializeResponse> {
    if (!this.context) throw new Error('Not connected');

    this._clientInfo = clientInfo;
    this._clientCapabilities = clientCapabilities;

    const req: InitializeRequest = {
      protocolVersion: 1,
      clientInfo: clientInfo ?? null,
      clientCapabilities: clientCapabilities ?? undefined,
    };

    const res = await this.context.request(methods.agent.initialize, req);
    this._agentInfo = res.agentInfo ?? null;
    this._capabilities = res.agentCapabilities ?? null;
    this._authMethods = res.authMethods ?? [];
    this.setStatus('connected');
    return res;
  }

  async newSession(cwd: string, mcpServers: NewSessionRequest['mcpServers'] = []): Promise<NewSessionResponse> {
    await this.ensureConnected();
    return this.context!.request(methods.agent.session.new, { cwd, mcpServers });
  }

  async forkSession(sessionId: string, cwd: string, mcpServers: ForkSessionRequest['mcpServers'] = []): Promise<ForkSessionResponse> {
    await this.ensureConnected();
    if (!this.canForkSession()) {
      throw new Error('session/fork is not supported by this agent');
    }
    return this.context!.request(methods.agent.session.fork, { sessionId, cwd, mcpServers });
  }

  async prompt(sessionId: string, prompt: PromptRequest['prompt']): Promise<PromptResponse> {
    await this.ensureConnected();
    return this.context!.request(methods.agent.session.prompt, { sessionId, prompt });
  }

  async cancel(sessionId: string): Promise<void> {
    await this.ensureConnected();
    const params: CancelNotification = { sessionId };
    await this.context!.notify(methods.agent.session.cancel, params);
  }

  async listSessions(cursor?: string, cwd?: string): Promise<ListSessionsResponse> {
    await this.ensureConnected();
    if (!this.canListSessions()) {
      throw new Error('session/list is not supported by this agent');
    }
    const params: ListSessionsRequest = {};
    if (cursor) params.cursor = cursor;
    if (cwd) params.cwd = cwd;
    return this.context!.request(methods.agent.session.list, params);
  }

  async loadSession(sessionId: string, cwd: string, mcpServers: LoadSessionRequest['mcpServers'] = []): Promise<LoadSessionResponse> {
    await this.ensureConnected();
    if (!this.canLoadSession()) {
      throw new Error('session/load is not supported by this agent');
    }
    return this.context!.request(methods.agent.session.load, { sessionId, cwd, mcpServers });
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
    return this.context!.request(methods.agent.session.resume, { sessionId, cwd, mcpServers });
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
    return this.context!.request(methods.agent.session.setConfigOption, params);
  }

  async closeSession(sessionId: string): Promise<CloseSessionResponse> {
    await this.ensureConnected();
    if (!this.canCloseSession()) {
      throw new Error('session/close is not supported by this agent');
    }
    const params: CloseSessionRequest = { sessionId };
    return this.context!.request(methods.agent.session.close, params);
  }

  async deleteSession(sessionId: string): Promise<DeleteSessionResponse> {
    await this.ensureConnected();
    if (!this.canDeleteSession()) {
      throw new Error('session/delete is not supported by this agent');
    }
    const params: DeleteSessionRequest = { sessionId };
    return this.context!.request(methods.agent.session.delete, params);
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
    return this.context!.request(methods.agent.authenticate, params);
  }

  async extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.ensureConnected();
    return this.context!.request<Record<string, unknown>, Record<string, unknown>>(method, params);
  }

  /**
   * Fetch the agent's skill catalog via the `_acp/skills/list` extension method.
   *
   * @param cwds Optional list of every workspace path the user currently has
   *   open. Forwarded to the agent so it can scope/filter the skills it reports
   *   (e.g. only return skills that apply to the open project roots). When
   *   provided, the agent is expected to return a per-cwd grouped array —
   *   `[{ cwd: "/a", skills: [...] }, ...]` — and each returned skill is
   *   stamped with the `cwd` of the entry it came from. Omit when the caller
   *   has no workspace context; the agent then returns a flat global catalog
   *   (no `cwd` on the skills). Unknown/optional fields are stripped before
   *   sending.
   */
  async listSkills(cwds?: string[]): Promise<Skill[]> {
    await this.ensureConnected();
    const params: Record<string, unknown> = {};
    if (cwds && cwds.length > 0) params.cwds = cwds;
    const res = await this.extMethod('_acp/skills/list', params);
    const entries = extractSkillEntries(res);
    return entries.map(({ cwd, skill }) => {
      if (cwd !== undefined) skill.cwd = cwd;
      return skill;
    });
  }

  async extNotification(method: string, params: Record<string, unknown>): Promise<void> {
    await this.ensureConnected();
    await this.context!.notify<Record<string, unknown>>(method, params);
  }

  disconnect(): void {
    this.transport?.disconnect();
    this.connection?.close();
    // connection.closed handler fires async → setStatus + closeHandlers + clear
    this.connection = null;
    this.context = null;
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
