import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ToolCallState } from '@acp-components/core';
import { ToolCallCard } from './ToolCallCard';

vi.mock('../../i18n', () => ({
  useI18n: () => ({
    t: (key: string) =>
      ({
        'toolCall.subagentBadge': 'Subagent',
        'toolCall.subagentHint': 'subagent task',
        'toolCall.statusPending': 'Pending',
        'toolCall.statusInProgress': 'In progress',
        'toolCall.statusCompleted': 'Completed',
        'toolCall.statusFailed': 'Failed',
        'toolCall.noPreview': 'No output yet',
      }[key] ?? key),
  }),
}));

function renderCard(toolCall: Partial<ToolCallState> & { toolCallId: string; title: string }, expanded = false) {
  return render(
    <ToolCallCard
      sessionId="s1"
      toolCall={toolCall as never}
      expanded={expanded}
      onExpandedChange={() => {}}
    />,
  );
}

describe('ToolCallCard — subagent detection via sourceToolName (no title parsing)', () => {
  it('renders a subagent badge when sourceToolName identifies a task/subagent', () => {
    renderCard({ toolCallId: 'tc1', title: 'Refactor module', status: 'in_progress', sourceToolName: 'task' });
    const card = screen.getByText('Refactor module').closest('[data-subagent]') as HTMLElement;
    expect(card.getAttribute('data-subagent')).toBe('true');
    expect(screen.getByText('Subagent')).toBeTruthy();
  });

  it('does NOT render a subagent badge for a regular tool, even if the title mentions "task"', () => {
    // Title says "Run task" but sourceToolName is a regular tool — proves the
    // badge is driven by sourceToolName, not by parsing the title.
    renderCard({ toolCallId: 'tc1', title: 'Run task now', status: 'in_progress', sourceToolName: 'execute' });
    const card = screen.getByText('Run task now').closest('[data-subagent]') as HTMLElement;
    expect(card.getAttribute('data-subagent')).toBe('false');
    expect(screen.queryByText('Subagent')).toBeNull();
  });

  it('does not treat a missing sourceToolName as a subagent', () => {
    renderCard({ toolCallId: 'tc1', title: 'Reading file', status: 'in_progress' });
    const card = screen.getByText('Reading file').closest('[data-subagent]') as HTMLElement;
    expect(card.getAttribute('data-subagent')).toBe('false');
    expect(screen.queryByText('Subagent')).toBeNull();
  });

  it('renders the localized status text', () => {
    renderCard({ toolCallId: 'tc1', title: 'Reading file', status: 'in_progress', sourceToolName: 'read' });
    expect(screen.getByText('In progress')).toBeTruthy();
  });

  it('renders a concise content preview when collapsed and content has text', () => {
    renderCard({
      toolCallId: 'tc1',
      title: 'Subagent work',
      status: 'in_progress',
      sourceToolName: 'task',
      content: [{ type: 'content', content: { type: 'text', text: 'Investigating the failing tests in module X' } } as never],
    });
    expect(screen.getByText('Investigating the failing tests in module X')).toBeTruthy();
  });

  it('renders OpenCode task XML results as readable subagent output', () => {
    renderCard({
      toolCallId: 'tc1',
      title: 'go.mod 존재 확인',
      status: 'completed',
      sourceToolName: 'task',
      content: [
        {
          type: 'content',
          content: {
            type: 'text',
            text: '<task id="ses_child" state="completed"> <task_result>go.mod 파일이 있습니다.</task_result> </task>',
          },
        } as never,
      ],
    });
    expect(screen.getByText('go.mod 파일이 있습니다.')).toBeTruthy();
    expect(screen.queryByText(/<task id=/)).toBeNull();
  });

  it('renders escaped OpenCode task XML results as readable expanded output', () => {
    renderCard(
      {
        toolCallId: 'tc1',
        title: 'go.mod 존재 확인',
        status: 'completed',
        sourceToolName: 'task',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: '&lt;task id=&quot;ses_child&quot; state=&quot;completed&quot;&gt;&lt;task_result&gt;go.mod 파일이 있습니다.&lt;/task_result&gt;&lt;/task&gt;',
            },
          } as never,
        ],
      },
      true,
    );
    expect(screen.getByText('go.mod 파일이 있습니다.')).toBeTruthy();
    expect(screen.queryByText(/&lt;task/)).toBeNull();
  });
  it('hides the preview when expanded', () => {
    renderCard(
      {
        toolCallId: 'tc1',
        title: 'Subagent work',
        status: 'in_progress',
        sourceToolName: 'task',
        content: [{ type: 'content', content: { type: 'text', text: 'Investigating the failing tests' } } as never],
      },
      true,
    );
    // The collapsed preview line should not be present while expanded (the full
    // body still renders the content below).
    expect(screen.queryByTestId('tool-call-preview')).toBeNull();
  });

  it('shows a no-output hint for an in-progress subagent with no content', () => {
    renderCard({ toolCallId: 'tc1', title: 'Subagent work', status: 'in_progress', sourceToolName: 'task' });
    expect(screen.getByText('No output yet')).toBeTruthy();
  });
  it('shows failed replay reason instead of pretending stale tools completed', () => {
    renderCard({
      toolCallId: 'tc1',
      title: '외부 설정 파일 확인',
      status: 'failed',
      sourceToolName: 'task',
      rawOutput: 'Tool status is unknown after session replay; the agent did not report this session as still running.',
    });
    expect(screen.getByText(/unknown after session replay/)).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
  });
});
