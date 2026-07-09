import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createdTransports, transportInstances, MockStdioTransport } = vi.hoisted(() => {
  const createdTransports: Array<{ command: string; args?: string[]; env?: Record<string, string> }> = [];
  const transportInstances: Array<{ emitClose: () => void }> = [];

  class MockStdioTransport {
    private closeHandlers = new Set<() => void>();

    constructor(opts: { command: string; args?: string[]; env?: Record<string, string> }) {
      createdTransports.push({ command: opts.command, args: opts.args, env: opts.env });
      transportInstances.push({ emitClose: () => this.emitClose() });
    }
    async connect() {
      return {};
    }

    disconnect() {
      this.emitClose();
    }

    onClose(handler: () => void) {
      this.closeHandlers.add(handler);
      return () => this.closeHandlers.delete(handler);
    }

    private emitClose() {
      for (const handler of this.closeHandlers) handler();
    }
  }

  return { createdTransports, transportInstances, MockStdioTransport };
});

vi.mock('../transport', () => ({
  StdioTransport: MockStdioTransport,
  HttpTransport: MockStdioTransport,
  WebSocketTransport: MockStdioTransport,
}));

vi.mock('@agentclientprotocol/sdk', () => {
  class MockConnection {
    closed = new Promise<void>(() => {});

    constructor() {}

    async initialize() {
      return {
        agentInfo: { name: 'mock-agent', version: '1.0.0' },
        agentCapabilities: { sessionCapabilities: { load: true, list: true } },
        authMethods: [{ id: 'token', name: 'Token' }],
      };
    }

    async newSession() {
      return { sessionId: 'sess-1' };
    }

    async unstable_forkSession() {
      return { sessionId: 'fork-1' };
    }

    async prompt() {
      return { stopReason: 'end_turn' };
    }

    async cancel() {}
    async listSessions() { return { sessions: [] }; }
    async loadSession() { return { session: { id: 'sess-1' } }; }
    async setSessionConfigOption() { return {}; }
    async closeSession() { return {}; }
    async deleteSession() { return {}; }
    async authenticate() { return {}; }
    async extMethod() { return {}; }
    async extNotification() {}
  }

  return { ClientSideConnection: MockConnection };
});

import { AcpClient } from './AcpClient';

describe('AcpClient lazy reconnect', () => {
  beforeEach(() => {
    createdTransports.length = 0;
    transportInstances.length = 0;
  });

  it('keeps authenticated env and initialization hook as the lazy reconnect source of truth', async () => {
    const client = new AcpClient();
    const initialized: string[] = [];

    client.setLazyConnect(
      { type: 'stdio', command: 'gjc', args: ['acp'], env: { BASE: '1' } },
      { name: 'test-client', version: '1.0.0' },
      undefined,
      (res) => initialized.push(res.agentInfo?.name ?? 'unknown'),
    );

    await client.newSession('/tmp');
    expect(createdTransports).toHaveLength(1);
    expect(createdTransports[0]?.env).toEqual({ BASE: '1' });
    expect(initialized).toEqual(['mock-agent']);

    await client.reconnectWithEnv({ TOKEN: 'secret' });
    expect(createdTransports).toHaveLength(2);
    expect(createdTransports[1]?.env).toEqual({ BASE: '1', TOKEN: 'secret' });
    expect(initialized).toEqual(['mock-agent', 'mock-agent']);

    transportInstances[0]?.emitClose();
    expect(client.status).toBe('connected');

    await client.newSession('/tmp');
    expect(createdTransports).toHaveLength(2);

    client.disconnect();
    await client.newSession('/tmp');
    expect(createdTransports).toHaveLength(3);
    expect(createdTransports[2]?.env).toEqual({ BASE: '1', TOKEN: 'secret' });
    expect(initialized).toEqual(['mock-agent', 'mock-agent', 'mock-agent']);
  });
});
