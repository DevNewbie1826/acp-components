import { describe, it, expect } from 'vitest';
import {
  SUBAGENT_TOOL_NAMES,
  isActiveTool,
  isSubagentToolName,
  deriveSessionActivity,
} from './activity';
import type { DeriveSessionActivityInput } from './activity';
import type { ToolCallState } from '../types';

// ---------------------------------------------------------------------------
// A fully-loaded, connected, idle session — the baseline every case overrides.
// ---------------------------------------------------------------------------

const base: DeriveSessionActivityInput = {
  status: 'loaded',
  loaded: true,
  connectionStatus: 'connected',
  isStreaming: false,
  hasPendingPermission: false,
  toolCalls: [],
};

function tc(overrides: Partial<ToolCallState> = {}): ToolCallState {
  return {
    toolCallId: 'tc-1',
    title: 'T',
    status: 'in_progress',
    content: [],
    locations: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// isActiveTool — pending and in_progress are the only active statuses
// ---------------------------------------------------------------------------

describe('isActiveTool', () => {
  it('treats pending and in_progress as active', () => {
    expect(isActiveTool('pending')).toBe(true);
    expect(isActiveTool('in_progress')).toBe(true);
  });

  it('treats completed and failed as inactive', () => {
    expect(isActiveTool('completed')).toBe(false);
    expect(isActiveTool('failed')).toBe(false);
  });

  it('treats missing status as inactive', () => {
    expect(isActiveTool(undefined)).toBe(false);
    expect(isActiveTool(null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Subagent detection — keyed on typed sourceToolName, never on title parsing
// ---------------------------------------------------------------------------

describe('isSubagentToolName / SUBAGENT_TOOL_NAMES', () => {
  it('exports the GJC subagent-spawning tool names', () => {
    expect(SUBAGENT_TOOL_NAMES).toContain('task');
    expect(SUBAGENT_TOOL_NAMES).toContain('subagent');
  });

  it('detects subagent tools by typed sourceToolName', () => {
    expect(isSubagentToolName('task')).toBe(true);
    expect(isSubagentToolName('subagent')).toBe(true);
  });

  it('does not classify ordinary tools as subagents', () => {
    expect(isSubagentToolName('bash')).toBe(false);
    expect(isSubagentToolName('read')).toBe(false);
    expect(isSubagentToolName('')).toBe(false);
  });

  it('handles missing sourceToolName', () => {
    expect(isSubagentToolName(undefined)).toBe(false);
    expect(isSubagentToolName(null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// deriveSessionActivity — precedence (highest → lowest) and idle-never
// ---------------------------------------------------------------------------

describe('deriveSessionActivity — precedence', () => {
  it('failed (connection error) overrides every other signal', () => {
    // Expired + streaming + active subagent tool + pending permission, yet the
    // hard connection error wins.
    expect(
      deriveSessionActivity({
        ...base,
        connectionStatus: 'error',
        status: 'expired',
        isStreaming: true,
        hasPendingPermission: true,
        toolCalls: [tc({ sourceToolName: 'task' })],
      }),
    ).toBe('failed');
  });

  it('expired overrides unavailable/recovering/loading/activity', () => {
    expect(
      deriveSessionActivity({ ...base, status: 'expired', isStreaming: true, toolCalls: [tc()] }),
    ).toBe('expired');
  });

  it('unavailable overrides recovering/loading/activity', () => {
    expect(
      deriveSessionActivity({ ...base, status: 'unavailable', isStreaming: true, toolCalls: [tc()] }),
    ).toBe('unavailable');
  });

  it('recovering overrides loading/activity', () => {
    expect(
      deriveSessionActivity({ ...base, status: 'recovering', isStreaming: true, toolCalls: [tc()] }),
    ).toBe('recovering');
  });

  it('loading overrides connection/activity states', () => {
    // Even while disconnected+loaded, an in-progress load reports loading.
    expect(
      deriveSessionActivity({
        ...base,
        status: 'loading',
        connectionStatus: 'disconnected',
        isStreaming: true,
        toolCalls: [tc()],
      }),
    ).toBe('loading');
  });

  it('disconnected (loaded) overrides activity even while streaming', () => {
    expect(
      deriveSessionActivity({
        ...base,
        connectionStatus: 'disconnected',
        isStreaming: true,
        toolCalls: [tc()],
      }),
    ).toBe('disconnected');
  });

  it('connecting + loaded => reconnecting (overrides activity)', () => {
    expect(
      deriveSessionActivity({
        ...base,
        connectionStatus: 'connecting',
        isStreaming: true,
        toolCalls: [tc({ sourceToolName: 'task' })],
      }),
    ).toBe('reconnecting');
  });

  it('unverified/unloaded overrides activity (not loaded => unverified)', () => {
    expect(
      deriveSessionActivity({ ...base, loaded: false, isStreaming: true, toolCalls: [tc()] }),
    ).toBe('unverified');
  });

  it('loaded but status=unverified => unverified', () => {
    expect(deriveSessionActivity({ ...base, status: 'unverified' })).toBe('unverified');
  });

  it('waiting_permission overrides running tools and responding', () => {
    expect(
      deriveSessionActivity({
        ...base,
        hasPendingPermission: true,
        isStreaming: true,
        toolCalls: [tc({ sourceToolName: 'task' })],
      }),
    ).toBe('waiting_permission');
  });

  it('running_subagent beats running_tool and responding', () => {
    expect(
      deriveSessionActivity({
        ...base,
        isStreaming: true,
        toolCalls: [tc({ sourceToolName: 'task' })],
      }),
    ).toBe('running_subagent');
  });

  it('running_tool beats responding (active non-subagent tool)', () => {
    expect(
      deriveSessionActivity({ ...base, isStreaming: true, toolCalls: [tc({ sourceToolName: 'bash' })] }),
    ).toBe('running_tool');
  });

  it('responding beats idle (streaming, no active tool)', () => {
    expect(deriveSessionActivity({ ...base, isStreaming: true })).toBe('responding');
  });

  it('server-reported running keeps a quiet session responding', () => {
    expect(deriveSessionActivity({ ...base, running: true })).toBe('responding');
  });

  it('waiting_permission and active tools still outrank server-reported running', () => {
    expect(deriveSessionActivity({ ...base, running: true, hasPendingPermission: true })).toBe('waiting_permission');
    expect(
      deriveSessionActivity({ ...base, running: true, toolCalls: [tc({ sourceToolName: 'bash' })] }),
    ).toBe('running_tool');
  });

  it('idle when loaded + connected + nothing happening', () => {
    expect(deriveSessionActivity({ ...base })).toBe('idle');
  });
});

// ---------------------------------------------------------------------------
// Lifecycle/connection states must NEVER degrade to idle
// ---------------------------------------------------------------------------

describe('deriveSessionActivity — lifecycle never idle', () => {
  it('loading with no streaming/tools is loading, not idle', () => {
    expect(deriveSessionActivity({ ...base, status: 'loading' })).toBe('loading');
  });

  it('recovering with no streaming/tools is recovering, not idle', () => {
    expect(deriveSessionActivity({ ...base, status: 'recovering' })).toBe('recovering');
  });

  it('disconnected (loaded) with no streaming/tools is disconnected, not idle', () => {
    expect(deriveSessionActivity({ ...base, connectionStatus: 'disconnected' })).toBe('disconnected');
  });

  it('reconnecting (loaded) with no streaming/tools is reconnecting, not idle', () => {
    expect(deriveSessionActivity({ ...base, connectionStatus: 'connecting' })).toBe('reconnecting');
  });

  it('unverified (not loaded) with no streaming/tools is unverified, not idle', () => {
    expect(deriveSessionActivity({ ...base, loaded: false })).toBe('unverified');
  });

  it('failed (connection error) with no streaming/tools is failed, not idle', () => {
    expect(deriveSessionActivity({ ...base, connectionStatus: 'error' })).toBe('failed');
  });

  it('connecting without loaded => unverified (not reconnecting, not idle)', () => {
    expect(deriveSessionActivity({ ...base, loaded: false, connectionStatus: 'connecting' })).toBe('unverified');
  });

  it('disconnected without loaded => unverified (not disconnected, not idle)', () => {
    expect(deriveSessionActivity({ ...base, loaded: false, connectionStatus: 'disconnected' })).toBe('unverified');
  });
});

// ---------------------------------------------------------------------------
// Active-tool semantics + no title parsing
// ---------------------------------------------------------------------------

describe('deriveSessionActivity — active tool semantics', () => {
  it('a pending tool is active (running_tool)', () => {
    expect(
      deriveSessionActivity({ ...base, toolCalls: [tc({ status: 'pending' })] }),
    ).toBe('running_tool');
  });

  it('completed and failed tools are NOT active (falls through to responding/idle)', () => {
    expect(
      deriveSessionActivity({ ...base, isStreaming: true, toolCalls: [tc({ status: 'completed' })] }),
    ).toBe('responding');
    expect(
      deriveSessionActivity({ ...base, toolCalls: [tc({ status: 'failed' })] }),
    ).toBe('idle');
  });

  it('does NOT infer subagent from the title — only from typed sourceToolName', () => {
    // A tool whose title mentions "subagent" but carries no sourceToolName is a
    // plain running_tool, proving detection never parses the title.
    expect(
      deriveSessionActivity({
        ...base,
        toolCalls: [tc({ title: 'Spawn subagent for analysis' })],
      }),
    ).toBe('running_tool');

    // The same tool with the typed sourceToolName is a subagent run.
    expect(
      deriveSessionActivity({
        ...base,
        toolCalls: [tc({ title: 'Spawn subagent for analysis', sourceToolName: 'task' })],
      }),
    ).toBe('running_subagent');
  });

  it('a subagent tool alongside an ordinary tool still reports running_subagent', () => {
    expect(
      deriveSessionActivity({
        ...base,
        toolCalls: [tc({ sourceToolName: 'bash' }), tc({ sourceToolName: 'subagent' })],
      }),
    ).toBe('running_subagent');
  });
});
