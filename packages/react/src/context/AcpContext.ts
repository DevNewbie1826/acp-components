import { createContext, useContext } from 'react';
import type { AcpClient, AgentConfig, AgentConnection, SessionId } from '@acp-components/core';

/**
 * Agent data-layer context: connection / session state for the configured
 * agents. This context carries ONLY agent-facing values — `getClient`,
 * the `agents` list, `addAgent`/`removeAgent`, `deleteSession`, and `isReady`.
 *
 * Raw ACP session ids are transport-only: they never appear on the public hook
 * APIs, which are `SessionKey`-typed (an opaque owner + raw-id encoding). The
 * single exception is `deleteSession`, a provider-owned authoritative delete
 * that runs ACP `session/delete` on the raw transport id. `useSessions` decodes
 * the owner from the composite key and routes both parts here, so consumers
 * never hold a raw id themselves.
 *
 * Workspace state (`workspaces`, `addWorkspace`, `removeWorkspace`) is NOT
 * here — it lives in `acpStore` and is exposed to UI via `useWorkspaces()`.
 * The two are orthogonal: this context is the agent connection state, while
 * workspaces are directory-scoped session groupings that persist across
 * agent reconnects. See `useWorkspaces` for the rationale.
 */
export interface AcpContextValue {
  getClient(agentId: string): AcpClient | null;
  agents: AgentConnection[];
  addAgent(config: AgentConfig): Promise<void>;
  removeAgent(agentId: string): Promise<void>;
  /**
   * Authoritative, tombstone-aware session delete. Provider-owned: forms the
   * composite `SessionKey` internally, runs ACP `session/delete` on the raw
   * transport id, tombstones the owner-scoped key, then removes the composite
   * row + transcript. Takes the raw id (not a `SessionKey`) only because the
   * provider owns the key/owner decoding — `useSessions` supplies both parts.
   */
  deleteSession(agentId: string, rawSessionId: SessionId): Promise<void>;
  isReady: boolean;
}

export const AcpContext = createContext<AcpContextValue | null>(null);

export function useAcpContext(): AcpContextValue {
  const ctx = useContext(AcpContext);
  if (!ctx) {
    throw new Error('useAcpContext must be used within an AcpProvider');
  }
  return ctx;
}
