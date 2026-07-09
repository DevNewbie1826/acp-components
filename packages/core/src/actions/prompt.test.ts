import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sendPrompt, cancelPrompt } from './prompt';
import { sessionStore } from '../store/sessionStore';
import { acpStore } from '../store/acpStore';
import type { PromptResponse } from '@agentclientprotocol/sdk';
import type { ContentBlock } from '@agentclientprotocol/sdk';

/** Minimal fake AcpClient — only the surface area that `prompt.ts` touches. */
interface FakePromptClient {
  prompt: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
}

function resetStores(): void {
  sessionStore.setState({ sessions: new Map() });
  acpStore.setState({
    agents: new Map(),
    workspaces: new Map(),
    activeSessionId: null,
    pendingAuth: null,
  });
}

const SID = 'sess-1';
const textBlock: ContentBlock = { type: 'text', text: 'hi', _meta: null, annotations: null };

beforeEach(() => {
  resetStores();
});

describe('sendPrompt', () => {
  it('adds a user message, flips streaming on, then off after success', async () => {
    const res: PromptResponse = { stopReason: 'end_turn', usage: null };
    const client: FakePromptClient = { prompt: vi.fn().mockResolvedValue(res), cancel: vi.fn() };

    const streamingSpy = vi.fn();
    const unsub = sessionStore.subscribe((s) => {
      const data = s.sessions.get(SID);
      if (data) streamingSpy(data.isStreaming);
    });

    await sendPrompt(client as unknown as Parameters<typeof sendPrompt>[0], SID, [textBlock]);

    // User message recorded.
    const data = sessionStore.getState().sessions.get(SID)!;
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].role).toBe('user');
    // prompt was called with the content blocks.
    expect(client.prompt).toHaveBeenCalledWith(SID, [textBlock]);
    // Streaming toggled on then off.
    expect(streamingSpy.mock.calls.map((c) => c[0])).toContain(true);
    expect(data.isStreaming).toBe(false);
    unsub();
  });

  it('sets stopReason on the user message when it is not end_turn', async () => {
    const res: PromptResponse = { stopReason: 'max_tokens', usage: null };
    const client: FakePromptClient = { prompt: vi.fn().mockResolvedValue(res), cancel: vi.fn() };
    await sendPrompt(client as unknown as Parameters<typeof sendPrompt>[0], SID, [textBlock]);
    expect(sessionStore.getState().sessions.get(SID)!.messages[0].stopReason).toBe('max_tokens');
  });

  it('does NOT set stopReason when it is end_turn', async () => {
    const res: PromptResponse = { stopReason: 'end_turn', usage: null };
    const client: FakePromptClient = { prompt: vi.fn().mockResolvedValue(res), cancel: vi.fn() };
    await sendPrompt(client as unknown as Parameters<typeof sendPrompt>[0], SID, [textBlock]);
    expect(sessionStore.getState().sessions.get(SID)!.messages[0].stopReason).toBeUndefined();
  });

  it('marks still-active tool calls completed when the prompt returns successfully', async () => {
    const res: PromptResponse = { stopReason: 'end_turn', usage: null };
    const client: FakePromptClient = {
      prompt: vi.fn().mockImplementation(async () => {
        sessionStore.getState().upsertToolCall(SID, {
          toolCallId: 'tc1',
          title: 'Task',
          status: 'in_progress',
          kind: 'other',
          content: [],
          locations: [],
          rawInput: null,
          rawOutput: null,
        } as never);
        return res;
      }),
      cancel: vi.fn(),
    };

    await sendPrompt(client as unknown as Parameters<typeof sendPrompt>[0], SID, [textBlock]);

    const data = sessionStore.getState().sessions.get(SID)!;
    expect(data.pendingToolCalls.get('tc1')?.status).toBe('completed');
    const toolPart = data.messages.flatMap((m) => m.parts).find((p) => p.type === 'tool_calls');
    expect(toolPart?.type === 'tool_calls' ? toolPart.toolCalls[0].status : undefined).toBe('completed');
  });

  it('restores isStreaming=false and rethrows when client.prompt rejects', async () => {
    const client: FakePromptClient = {
      prompt: vi.fn().mockRejectedValue(new Error('boom')),
      cancel: vi.fn(),
    };
    await expect(
      sendPrompt(client as unknown as Parameters<typeof sendPrompt>[0], SID, [textBlock]),
    ).rejects.toThrow('boom');
    expect(sessionStore.getState().sessions.get(SID)!.isStreaming).toBe(false);
    // User message was still added before the call.
    expect(sessionStore.getState().sessions.get(SID)!.messages).toHaveLength(1);
  });

  it('returns the PromptResponse from the client', async () => {
    const res: PromptResponse = { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } };
    const client: FakePromptClient = { prompt: vi.fn().mockResolvedValue(res), cancel: vi.fn() };
    const out = await sendPrompt(client as unknown as Parameters<typeof sendPrompt>[0], SID, [textBlock]);
    expect(out).toBe(res);
  });
});

describe('cancelPrompt', () => {
  it('forwards cancel to the client', async () => {
    const client: FakePromptClient = { prompt: vi.fn(), cancel: vi.fn().mockResolvedValue(undefined) };
    await cancelPrompt(client as unknown as Parameters<typeof cancelPrompt>[0], SID);
    expect(client.cancel).toHaveBeenCalledWith(SID);
  });
});

describe('sendPrompt — recovery & payload preservation', () => {
  const CWD = '/w';
  const AGENT = 'a1';

  function seedSession(overrides: Record<string, unknown> = {}): void {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({
      id: SID,
      cwd: CWD,
      agentId: AGENT,
      loaded: true,
      status: 'loaded',
      ...overrides,
    });
  }

  it('retries once with the full original payload when recovery succeeds, then clears it', async () => {
    seedSession();
    const client = {
      prompt: vi
        .fn()
        .mockRejectedValueOnce(new Error('Session not found'))
        .mockResolvedValueOnce({ stopReason: 'end_turn', usage: null } as PromptResponse),
      cancel: vi.fn(),
      canResumeSession: () => true,
      resumeSession: vi.fn().mockResolvedValue({}), // reconciliation → valid
    };

    const res = await sendPrompt(client as never, SID, [textBlock]);

    expect(res.stopReason).toBe('end_turn');
    expect(client.prompt).toHaveBeenCalledTimes(2);
    // Retry used the full original payload.
    expect(client.prompt).toHaveBeenNthCalledWith(2, SID, [textBlock]);
    // Payload cleared after the successful retry; session back to loaded.
    const meta = acpStore.getState().workspaces.get(CWD)!.sessions.get(SID)!;
    expect(meta.pendingPrompt).toBeUndefined();
    expect(meta.inFlightPrompt).toBeUndefined();
    expect(meta.status).toBe('loaded');
  });

  it('keeps the prompt payload intact and surfaces expired state when recovery confirms gone', async () => {
    seedSession();
    const client = {
      prompt: vi.fn().mockRejectedValue(new Error('Session not found')),
      cancel: vi.fn(),
      canResumeSession: () => false,
      canLoadSession: () => false,
      canListSessions: () => true,
      listSessions: vi.fn().mockResolvedValue({ sessions: [], nextCursor: null }), // absent → expired
    };

    await expect(sendPrompt(client as never, SID, [textBlock])).rejects.toThrow(/not found/i);

    const meta = acpStore.getState().workspaces.get(CWD)!.sessions.get(SID)!;
    // Payload preserved verbatim for retry/recovery.
    expect(meta.pendingPrompt).toEqual([textBlock]);
    expect(meta.inFlightPrompt).toBeUndefined();
    expect(meta.status).toBe('expired');
  });

  it('short-circuits an already-expired session without firing a doomed prompt, preserving payload', async () => {
    seedSession({ status: 'expired', disabledReason: 'Session no longer exists on the agent' });
    const promptFn = vi.fn();
    const client = { prompt: promptFn, cancel: vi.fn() };

    await expect(sendPrompt(client as never, SID, [textBlock])).rejects.toThrow(/no longer exists/i);

    // No doomed prompt call; payload preserved intact.
    expect(promptFn).not.toHaveBeenCalled();
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.get(SID)!.pendingPrompt).toEqual([textBlock]);
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.get(SID)!.inFlightPrompt).toBeUndefined();
    expect(sessionStore.getState().sessions.get(SID)!.isStreaming).toBe(false);
  });
});

describe('sendPrompt — prompt delivery boundary', () => {
  const CWD = '/w';
  const AGENT = 'a1';

  function seedSession(overrides: Record<string, unknown> = {}): void {
    acpStore.getState().addWorkspace(CWD);
    acpStore.getState().addSession({
      id: SID,
      cwd: CWD,
      agentId: AGENT,
      loaded: true,
      status: 'loaded',
      ...overrides,
    });
  }

  it('does NOT classify a delivered-then-failed prompt as undelivered', async () => {
    seedSession();
    const client = {
      prompt: vi.fn().mockRejectedValue(new Error('agent crashed mid-turn')),
      cancel: vi.fn(),
    };

    await expect(sendPrompt(client as never, SID, [textBlock])).rejects.toThrow('agent crashed mid-turn');

    const meta = acpStore.getState().workspaces.get(CWD)!.sessions.get(SID)!;
    // Delivered then failed: payload NOT preserved as pending; in-flight cleared.
    expect(meta.pendingPrompt).toBeUndefined();
    expect(meta.inFlightPrompt).toBeUndefined();
    // User message present but NOT marked failed delivery (it WAS delivered).
    const msgs = sessionStore.getState().sessions.get(SID)!.messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].delivery).toBeUndefined();
    expect(sessionStore.getState().sessions.get(SID)!.isStreaming).toBe(false);
  });

  it('fails still-active tool calls when a delivered prompt fails mid-turn', async () => {
    seedSession();
    const client = {
      prompt: vi.fn().mockImplementation(async () => {
        sessionStore.getState().upsertToolCall(SID, {
          toolCallId: 'tc-mid',
          title: 'Task',
          status: 'in_progress',
          kind: 'other',
          content: [],
          locations: [],
          rawInput: null,
          rawOutput: null,
        } as never);
        throw new Error('boom mid-turn');
      }),
      cancel: vi.fn(),
    };

    await expect(sendPrompt(client as never, SID, [textBlock])).rejects.toThrow('boom mid-turn');

    expect(sessionStore.getState().sessions.get(SID)!.pendingToolCalls.get('tc-mid')?.status).toBe('failed');
  });

  it('does not insert a user message for an already-expired session (boundary before optimistic insert)', async () => {
    seedSession({ status: 'expired', disabledReason: 'gone' });
    const promptFn = vi.fn();
    const client = { prompt: promptFn, cancel: vi.fn() };

    await expect(sendPrompt(client as never, SID, [textBlock])).rejects.toThrow('gone');

    expect(promptFn).not.toHaveBeenCalled();
    // No optimistic user message was inserted before the throw.
    expect(sessionStore.getState().sessions.get(SID)?.messages ?? []).toHaveLength(0);
    expect(acpStore.getState().workspaces.get(CWD)!.sessions.get(SID)!.pendingPrompt).toEqual([textBlock]);
  });
});

describe('cancelPrompt — terminal cleanup', () => {
  it('fails still-active tool calls and clears streaming/in-flight', async () => {
    sessionStore.getState().ensureSession(SID);
    sessionStore.getState().upsertToolCall(SID, {
      toolCallId: 'tc1',
      title: 'T',
      status: 'in_progress',
      kind: 'other',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    } as never);
    sessionStore.getState().setIsStreaming(SID, true);

    const client = { cancel: vi.fn().mockResolvedValue(undefined) };
    await cancelPrompt(client as never, SID);

    const data = sessionStore.getState().sessions.get(SID)!;
    expect(data.pendingToolCalls.get('tc1')?.status).toBe('failed');
    expect(data.isStreaming).toBe(false);
  });

  it('still fails active tools and clears state when client.cancel rejects', async () => {
    sessionStore.getState().ensureSession(SID);
    sessionStore.getState().upsertToolCall(SID, {
      toolCallId: 'tc1',
      title: 'T',
      status: 'in_progress',
      kind: 'other',
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
    } as never);
    sessionStore.getState().setIsStreaming(SID, true);

    const client = { cancel: vi.fn().mockRejectedValue(new Error('cancel failed')) };
    await expect(cancelPrompt(client as never, SID)).rejects.toThrow('cancel failed');

    const data = sessionStore.getState().sessions.get(SID)!;
    expect(data.pendingToolCalls.get('tc1')?.status).toBe('failed');
    expect(data.isStreaming).toBe(false);
  });
});
