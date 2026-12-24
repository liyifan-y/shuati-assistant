import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import type { GradeResult, QuestionDto, SessionDto } from '../src/shared/contracts/domain';
import { makeAppValue, renderWithApp } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import PracticePage from '../src/features/practice/PracticePage';

const callMock = vi.mocked(call);

const q1: QuestionDto = {
  id: 'q1',
  chapterId: 'ch1',
  displayNo: '1',
  kind: 'single_choice',
  stem: '下列各项中，属于会计基本假设的是（  ）。',
  options: [
    { key: 'A', text: '权责发生制', sortIndex: 0 },
    { key: 'B', text: '会计主体', sortIndex: 1 },
    { key: 'C', text: '历史成本', sortIndex: 2 },
    { key: 'D', text: '谨慎性', sortIndex: 3 },
  ],
  correctKeys: ['B'],
  explanation: '会计基本假设包括会计主体、持续经营、会计分期和货币计量。',
  reviewStatus: 'confirmed',
  warnings: [],
  confidence: 0.95,
  sources: [{ sourceId: 'src1', role: 'question', pageStart: 2, pageEnd: 2, excerpt: null }],
  revision: 1,
  updatedAt: '2026-12-21T00:00:00.000Z',
};

const q2: QuestionDto = {
  ...q1,
  id: 'q2',
  displayNo: '4',
  kind: 'multiple_choice',
  stem: '下列各项中，属于会计要素的有（  ）。',
  options: [
    { key: 'A', text: '资产', sortIndex: 0 },
    { key: 'B', text: '负债', sortIndex: 1 },
    { key: 'C', text: '所有者权益', sortIndex: 2 },
    { key: 'D', text: '利润', sortIndex: 3 },
  ],
  correctKeys: ['A', 'B', 'D'],
  explanation: '资产、负债、所有者权益、收入、费用和利润均为会计要素。',
};

interface ServerState {
  index: number;
  attempts: Record<string, { selected: string[]; correct: boolean }>;
  wrong: { status: 'none' | 'active' | 'mastered' | 'removed'; count: number };
}

function setupServer(): ServerState {
  const state: ServerState = { index: 0, attempts: {}, wrong: { status: 'none', count: 0 } };
  const pool = [q1, q2];
  const session = (over: Partial<SessionDto> = {}): SessionDto => {
    const attempts = Object.values(state.attempts);
    return {
      id: 'sess1',
      mode: 'practice',
      filter: {},
      status: 'active',
      currentIndex: state.index,
      totalQuestions: pool.length,
      answeredCount: attempts.length,
      correctCount: attempts.filter((a) => a.correct).length,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
      finishedAt: null,
      ...over,
    };
  };
  callMock.mockImplementation(async (name: string, args?: any) => {
    switch (name) {
      case 'list_sessions':
        return [] as never;
      case 'start_practice':
        state.index = 0;
        return session() as never;
      case 'get_next_question':
        return (pool[state.index] ?? null) as never;
      case 'submit_answer': {
        const q = pool.find((x) => x.id === args.questionId)!;
        const selected: string[] = [...args.selectedKeys].map((k: string) => k.toUpperCase()).sort();
        const correct = [...q.correctKeys].sort();
        const isCorrect = selected.length === correct.length && selected.every((k, i) => k === correct[i]);
        state.attempts[q.id] = { selected, correct: isCorrect };
        if (!isCorrect) {
          state.wrong = { status: 'active', count: state.wrong.status === 'active' ? state.wrong.count + 1 : 1 };
        }
        state.index += 1;
        const res: GradeResult = {
          questionId: q.id,
          sessionId: 'sess1',
          isCorrect,
          selectedKeys: selected,
          correctKeys: q.correctKeys,
          explanation: q.explanation,
          wrongStatus: state.wrong.status,
          wrongCount: state.wrong.count,
          duplicate: false,
          questionRevision: q.revision,
        };
        return res as never;
      }
      case 'resume_practice':
        return session({ status: state.index >= pool.length ? 'completed' : 'active' }) as never;
      case 'get_question_meta': {
        const qid = args.questionId as string;
        const att = state.attempts[qid];
        const wrongStatus = att && !att.correct ? state.wrong.status : 'none';
        return { questionId: qid, tags: [], wrongStatus, wrongCount: att && !att.correct ? state.wrong.count : 0, lastWrongAt: null, reasonTags: [] } as never;
      }
      case 'set_question_tag':
      case 'resolve_wrong_item':
        return null as never;
      default:
        return null as never;
    }
  });
  return state;
}

describe('PracticePage（刷题）', () => {
  beforeEach(() => {
    callMock.mockReset();
  });

  it('开始练习 → 键盘选答案 → 提交判对 → 显示解析 → 下一题 → 多选少选判错并入错题集 → 完成', async () => {
    setupServer();
    renderWithApp(<PracticePage />, makeAppValue());

    expect(await screen.findByText('开始练习')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /开始 \/ 继续练习/ }));

    // 第 1 题（单选）
    expect(await screen.findByText(/属于会计基本假设的是/)).toBeInTheDocument();
    // 数字键 2 → 选中 B
    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => expect(screen.getByRole('button', { name: /会计主体/ })).toHaveAttribute('aria-pressed', 'true'));
    // Enter 提交
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('✓ 回答正确')).toBeInTheDocument();
    expect(screen.getByText('我的答案：B')).toBeInTheDocument();
    expect(screen.getByText('正确答案：B')).toBeInTheDocument();
    expect(screen.getByText(/会计基本假设包括会计主体、持续经营/)).toBeInTheDocument();

    // 再次 Enter → 下一题（多选）
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText(/属于会计要素的有/)).toBeInTheDocument();

    // 少选：只选 A、B（正确答案 A、B、D）→ 判错
    fireEvent.keyDown(window, { key: '1' });
    fireEvent.keyDown(window, { key: '2' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('✕ 回答错误')).toBeInTheDocument();
    expect(screen.getByText('我的答案：A、B')).toBeInTheDocument();
    expect(screen.getByText('正确答案：A、B、D')).toBeInTheDocument();
    expect(screen.getByText('错题状态：错题集中')).toBeInTheDocument();
    expect(screen.getByText(/已自动加入错题集/)).toBeInTheDocument();

    // 再 Enter → 没有下一题 → 完成视图
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('本次练习完成')).toBeInTheDocument();
    expect(screen.getByText(/共 2 题，已答 2 题，正确 1 题/)).toBeInTheDocument();
    expect(screen.getAllByText(/正确率 50%/).length).toBeGreaterThan(0);
  });

  it('未选选项点击提交会提示，不调用 submit_answer', async () => {
    setupServer();
    const app = makeAppValue();
    renderWithApp(<PracticePage />, app);
    await userEvent.click(await screen.findByRole('button', { name: /开始 \/ 继续练习/ }));
    expect(await screen.findByText(/属于会计基本假设的是/)).toBeInTheDocument();
    // 未选选项时按钮为禁用态；按 Enter 会给出提示而不发起提交
    expect(screen.getByRole('button', { name: /提交答案/ })).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(app.toast).toHaveBeenCalledWith(expect.stringContaining('请先选择选项'), 'info'));
    expect(callMock).not.toHaveBeenCalledWith('submit_answer', expect.anything());
  });

  it('单选模式下点击另一个选项会替换选择', async () => {
    setupServer();
    renderWithApp(<PracticePage />, makeAppValue());
    await userEvent.click(await screen.findByRole('button', { name: /开始 \/ 继续练习/ }));
    await screen.findByText(/属于会计基本假设的是/);
    const optA = screen.getByRole('button', { name: /权责发生制/ });
    const optB = screen.getByRole('button', { name: /会计主体/ });
    await userEvent.click(optA);
    expect(optA).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(optB);
    expect(optB).toHaveAttribute('aria-pressed', 'true');
    expect(optA).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/已选：B/)).toBeInTheDocument();
  });
});
