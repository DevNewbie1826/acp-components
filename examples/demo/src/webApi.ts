// ---------------------------------------------------------------------------
// Typed client for the G003 backend APIs backing the web/PWA wizards.
//
// The Go server (pkg/httpapi) exposes these routes (Vite proxies /api/* to it
// in dev; same-origin in the single-port PWA build):
//   GET    /api/agents              → Agent[]
//   POST   /api/agents              → Agent            (upsert by id)
//   DELETE /api/agents?id=<id>      → 204
//   GET    /api/agent-presets       → Agent[]          (built-in defaults)
//   GET    /api/workspaces          → WorkspaceRecord[]
//   POST   /api/workspaces          → WorkspaceRecord  (body: { name?, path })
//   DELETE /api/workspaces?id=<id>  → 204
//   GET    /api/fs/roots            → { home?, cwd? }
//   GET    /api/fs/browse?path=<p>  → BrowseEntry[]
//
// The shapes mirror the Go structs in pkg/agents, pkg/workspaces and
// pkg/httpapi/fsbrowse.go so the demo types against the real contract.
// ---------------------------------------------------------------------------

import type { AgentConfig } from '@acp-components/react';

/** Agent permission-handling mode (mirrors pkg/agents.Agent.PermissionMode). */
export type PermissionMode = 'auto' | 'prompt' | 'always-allow';

/** One configurable ACP agent (mirrors pkg/agents.Agent). */
export interface Agent {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  permissionMode: PermissionMode;
}

/** One named directory bookmark (mirrors pkg/workspaces.Workspace). */
export interface WorkspaceRecord {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  updatedAt: string;
}

/** One row of the folder picker (mirrors pkg/httpapi browseEntry). */
export interface BrowseEntry {
  name: string;
  path: string;
  kind: 'file' | 'directory';
}

/** Folder-picker starting points (mirrors /api/fs/roots). */
export interface FsRoots {
  home?: string;
  cwd?: string;
}

// ---------------------------------------------------------------------------
// Low-level fetch helpers
// ---------------------------------------------------------------------------

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (body && typeof body.error === 'string') return body.error;
  } catch {
    /* non-JSON error body */
  }
  return `HTTP ${res.status}`;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

async function sendJson<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(await readError(res));
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

export function fetchAgents(): Promise<Agent[]> {
  return getJson<Agent[]>('/api/agents');
}

export function fetchAgentPresets(): Promise<Agent[]> {
  return getJson<Agent[]>('/api/agent-presets');
}

export function upsertAgent(agent: Agent): Promise<Agent> {
  return sendJson<Agent>('POST', '/api/agents', agent);
}

export async function deleteAgent(id: string): Promise<void> {
  await sendJson<void>('DELETE', `/api/agents?id=${encodeURIComponent(id)}`);
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

export function fetchWorkspaces(): Promise<WorkspaceRecord[]> {
  return getJson<WorkspaceRecord[]>('/api/workspaces');
}

export function addWorkspaceRecord(input: { name?: string; path: string }): Promise<WorkspaceRecord> {
  return sendJson<WorkspaceRecord>('POST', '/api/workspaces', input);
}

export async function deleteWorkspaceRecord(id: string): Promise<void> {
  await sendJson<void>('DELETE', `/api/workspaces?id=${encodeURIComponent(id)}`);
}

// ---------------------------------------------------------------------------
// Filesystem picker
// ---------------------------------------------------------------------------

export function fetchFsRoots(): Promise<FsRoots> {
  return getJson<FsRoots>('/api/fs/roots');
}

export function fetchFsBrowse(path: string): Promise<BrowseEntry[]> {
  return getJson<BrowseEntry[]>(`/api/fs/browse?path=${encodeURIComponent(path)}`);
}

// ---------------------------------------------------------------------------
// WebSocket transport wiring (1 ACP config : N sessions by agent id)
// ---------------------------------------------------------------------------

/** Derive the per-origin ACP WebSocket base URL (ws/wss from the page scheme). */
export function acpWsBase(): string {
  if (typeof window === 'undefined') return 'ws://localhost/acp';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/acp`;
}

/** The per-agent WebSocket URL: /acp?agent=<id> routes to that agent config. */
export function agentWsUrl(id: string): string {
  return `${acpWsBase()}?agent=${encodeURIComponent(id)}`;
}

/**
 * Map a backend Agent to an AcpProvider AgentConfig with a websocket transport.
 * Used both at boot and when the settings wizard (re)connects an agent.
 */
export function agentToConfig(agent: Agent): AgentConfig {
  return {
    id: agent.id,
    name: agent.name || agent.id,
    transport: { type: 'websocket', url: agentWsUrl(agent.id) },
    // Permission handling is advertised as the explicit UI source via the ACP
    // client-capability extension clientCapabilities._meta.gjc.permissionHandling.
    // GJC reads this first; GJC_ACP_PERMISSION_MODE (injected server-side into
    // the child env) is only the fallback when this capability is absent.
    clientCapabilities: {
      _meta: { gjc: { permissionHandling: resolvePermissionHandling(agent) } },
    },
  };
}

/**
 * Resolve an agent's permission mode to the capability value advertised to the
 * agent. Valid enum values are forwarded verbatim. Missing/empty legacy values
 * match the backend's ResolvedPermissionMode fallback (GJC id OR command =
 * "auto", every other agent = "prompt"). An invalid present value always falls
 * back to "prompt" so malformed client state cannot silently become yolo.
 */
function resolvePermissionHandling(agent: Agent): PermissionMode {
  if (
    agent.permissionMode === 'auto' ||
    agent.permissionMode === 'prompt' ||
    agent.permissionMode === 'always-allow'
  ) {
    return agent.permissionMode;
  }

  if (agent.permissionMode == null || agent.permissionMode === '') {
    const id = String(agent.id ?? '').trim().toLowerCase();
    const command = String(agent.command ?? '').trim().toLowerCase();
    return id === 'gjc' || command === 'gjc' ? 'auto' : 'prompt';
  }

  return 'prompt';
}

/** Map only the enabled backend agents to websocket transports. */
export function enabledAgentConfigs(agents: Agent[]): AgentConfig[] {
  return agents.filter((a) => a.enabled).map(agentToConfig);
}

// ---------------------------------------------------------------------------
// Boot resolution — /api/agents is authoritative, presets are offline fallback
// ---------------------------------------------------------------------------

const DEFAULT_AGENTS: Agent[] = [
  { id: 'gjc', name: 'GJC', command: 'gjc', args: ['acp'], env: {}, enabled: true, permissionMode: 'auto' },
];

export type AgentSource = 'agents' | 'presets' | 'default';

/**
 * Resolve the agent list for boot. /api/agents is authoritative even when it
 * returns an empty list: an intentionally cleared persistent store must not be
 * repopulated on the client. Presets and the hard-coded default are used only
 * when the backend routes are unreachable.
 */
export async function resolveBootAgents(): Promise<{ agents: Agent[]; source: AgentSource }> {
  try {
    const list = await fetchAgents();
    return { agents: normalizeAgents(list), source: 'agents' };
  } catch {
    /* backend unreachable → try presets */
  }
  try {
    const presets = await fetchAgentPresets();
    if (presets.length > 0) return { agents: normalizeAgents(presets), source: 'presets' };
  } catch {
    /* presets unreachable → default */
  }
  return { agents: DEFAULT_AGENTS.map(normalizeAgent), source: 'default' };
}

/**
 * Resolve the workspace list for boot. /api/workspaces is the single
 * authoritative source: workspaces must never be seeded from browser storage.
 * On any failure (server down, malformed payload) this resolves to an empty
 * list rather than rejecting — boot must never hang on a workspace fetch, and a
 * fresh browser simply shows no preexisting workspaces until the server is up.
 */
export async function resolveBootWorkspaces(): Promise<WorkspaceRecord[]> {
  try {
    return await fetchWorkspaces();
  } catch {
    return [];
  }
}

/** Guard against a malformed row missing args/env (the backend always sends them). */
function normalizeAgent(a: Agent): Agent {
  return {
    id: a.id,
    name: a.name,
    command: a.command,
    args: Array.isArray(a.args) ? a.args.slice() : [],
    env: a.env && typeof a.env === 'object' ? { ...a.env } : {},
    enabled: a.enabled !== false,
    permissionMode: resolvePermissionHandling(a),
  };
}

function normalizeAgents(list: Agent[]): Agent[] {
  return list.map(normalizeAgent);
}

// ---------------------------------------------------------------------------
// Form helpers — args/env <-> text editing
// ---------------------------------------------------------------------------

/** Split a whitespace-separated args string into an argv. */
export function parseArgs(text: string): string[] {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

/** Parse `KEY=VALUE` lines (blank/# lines ignored) into an env map. */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return env;
}

/** Render an env map as `KEY=VALUE` lines for editing. */
export function stringifyEnv(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}
