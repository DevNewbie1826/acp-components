import type { SessionId } from '@agentclientprotocol/sdk';

/**
 * Composite session identity for all internal core state.
 *
 * Internal maps are keyed by {@link SessionKey} — an opaque encoding of the
 * owning `(agentId, raw ACP sessionId)` pair — so two agents that independently
 * use the same raw transport session id NEVER collide in a shared structure,
 * whether across workspaces or within a single workspace.
 *
 * Invariant: the raw ACP `sessionId` appears ONLY at ACP transport boundaries
 * (read from / written to `SessionInfo.sessionId` / `SessionMeta.id`). Every
 * internal lookup, update, and removal is `SessionKey`-based. The helpers below
 * are the ONLY way to construct or decode a `SessionKey`.
 */

/** NUL is used as the separator because it cannot legally appear in either id. */
const NUL = '\u0000';

/**
 * Nominal brand. A `SessionKey` is structurally a string but is NOT assignable
 * to/from a raw `SessionId`, so accidentally using one where the other belongs
 * is a compile-time error rather than a silent cross-agent collision.
 */
declare const sessionKeyBrand: unique symbol;
export type SessionKey = string & { readonly [sessionKeyBrand]: true };

/** The two components a {@link SessionKey} encodes. */
export interface SessionRef {
  /** Owning agent id; never empty. */
  agentId: string;
  /** Raw ACP session id as observed at the transport boundary; never empty. */
  sessionId: SessionId;
}

/**
 * Encode an `(agentId, raw sessionId)` pair into a {@link SessionKey}.
 *
 * Fail-fast: empty components or an embedded NUL would corrupt the separator
 * and silently merge distinct sessions, so they are rejected here rather than
 * producing a colliding key.
 */
export function sessionKey(agentId: string, sessionId: SessionId): SessionKey {
  if (typeof agentId !== 'string' || agentId === '') {
    throw new Error('sessionKey: agentId must be a non-empty string');
  }
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new Error('sessionKey: sessionId must be a non-empty string');
  }
  if (agentId.includes(NUL) || sessionId.includes(NUL)) {
    throw new Error('sessionKey: components must not contain a NUL separator');
  }
  return `${agentId}${NUL}${sessionId}` as SessionKey;
}

/**
 * Split a {@link SessionKey} back into its owner + raw session id.
 * Throws on a malformed key (defense-in-depth; well-formed keys come only from
 * {@link sessionKey}).
 */
export function refFromSessionKey(key: SessionKey): SessionRef {
  const sep = key.indexOf(NUL);
  if (sep <= 0 || sep === key.length - 1) {
    throw new Error('refFromSessionKey: malformed SessionKey');
  }
  return { agentId: key.slice(0, sep), sessionId: key.slice(sep + 1) as SessionId };
}

/**
 * Extract the raw ACP session id from a {@link SessionKey}. Use only at
 * transport boundaries where the protocol expects a raw {@link SessionId}.
 */
export function rawSessionId(key: SessionKey): SessionId {
  const sep = key.indexOf(NUL);
  if (sep <= 0 || sep === key.length - 1) {
    throw new Error('rawSessionId: malformed SessionKey');
  }
  return key.slice(sep + 1) as SessionId;
}
