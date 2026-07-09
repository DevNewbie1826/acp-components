import { describe, expect, it, vi } from 'vitest';
import {
  loadActiveSessionId,
  loadSessions,
  loadWorkspaces,
  saveSessions,
  saveWorkspaces,
} from './PlatformWorkspacesAuto';
import type { PlatformStorage } from '@acp-components/core';

function makeStorage(): PlatformStorage {
  return {
    getItem: vi.fn().mockResolvedValue('["/stale"]'),
    setItem: vi.fn().mockResolvedValue(undefined),
    removeItem: vi.fn().mockResolvedValue(undefined),
  };
}

describe('PlatformWorkspacesAuto legacy helpers', () => {
  it('never rehydrates ACP-derived workspace/session/active state from storage', async () => {
    const storage = makeStorage();

    await expect(loadWorkspaces(storage)).resolves.toEqual([]);
    await expect(loadSessions(storage)).resolves.toEqual([]);
    await expect(loadActiveSessionId(storage)).resolves.toBeNull();

    expect(storage.getItem).not.toHaveBeenCalled();
  });

  it('never persists ACP-derived workspace/session/active state to storage', async () => {
    const storage = makeStorage();

    await saveWorkspaces(storage, ['/server-owned']);
    await saveSessions(storage, [{ id: 's1', cwd: '/server-owned', agentId: 'a1', loaded: false }], 's1');

    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });
});
