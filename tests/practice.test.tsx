import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import type { GradeResult, QuestionDto, SessionDto, SheetItemDto } from '../src/shared/contracts/domain';
import { makeAppValue, renderWithApp, sampleTree } from './helpers';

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
  displayNo: '1.1',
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
  confidence: 1,
  sources: [{ sourceId: 'src1', role: 'question', pageStart: 2, pageEnd: 2, excerpt: null }],
  revision: 0,
  updatedAt: '2026-12-21T00:00:00.000Z',
};

const q2: QuestionDto = {
  ...q1,
  id: 'q2',
  displayNo: '1.4',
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

const q3: QuestionDto = {
  ...q1,
  id: 'q3',
  displayNo: '1.16',
  kind: 'calculation',
  stem: '甲公司对投资性房地产采用公允价值模式进行后续计量……\n要求：\n（1）编制相关会计分录。',
  options: [],
  correctKeys: [],
  explanation: '（1）会计分录为：\n借：投资性房地产——成本 16 000\n贷：固定资产 15 000',
};

const q4tf: QuestionDto = {
  ...q1,
  id: 'q4',
  displayNo: '2.1',
  kind: 'true_false',
  stem: '企业应当以权责发生制为基础进行会计确认、计量和报告。（  ）',
  options: [],
  correctKeys: ['T'],
  explanation: '企业应当以权责发生制为基础进行会计确认、计量和报告，该说法正确。',
};

const q5sa: QuestionDto = {
  ...q1,
  id: 'q5',
  displayNo: '2.2',
  kind: 'short_answer',
  stem: '简述会计基本假设的内容。',
  options: [],
  correctKeys: [],
  explanation: '会计基本假设包括会计主体、持续经营、会计分期和货币计量。',
};

const defaultPool = [q1, q2, q3];

interface AttemptState {
  selected: string[];
  correct: boolean;
  userAnswer: string | null;
}

interface ServerState {
  index: number;
  attempts: Record<string, AttemptState>;
  wrong: { status: 'none' | 'active' | 'mastered' | 'removed'; count: number };
  deletedSessions: string[];
}

function setupServer(opts: { sessions?: SessionDto[]; pool?: QuestionDto[] } = {}): ServerState {
  const pool = opts.pool ?? defaultPool;
  const state: ServerState = { index: 0, attempts: {}, wrong: { status: 'none', count: 0 }, deletedSessions: [] };
  let lastFilter: SessionDto['filter'] = {};
  const session = (over: Partial<SessionDto> = {}): SessionDto => {
    const attempts = Object.values(state.attempts);
    const done = attempts.length >= pool.length;
    return {
      id: 'sess1',
      mode: 'practice',
      filter: {},
      status: done ? 'completed' : 'active',
      currentIndex: state.index,
      totalQuestions: pool.length,
      answeredCount: attempts.length,
      correctCount: attempts.filter((a) => a.correct).length,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
      finishedAt: done ? '2026-12-21T00:10:00.000Z' : null,
      ...over,
    };
  };
  const sheet = (): SheetItemDto[] =>
    pool.map((q, i) => {
      const a = state.attempts[q.id];
      return {
        index: i,
        questionId: q.id,
        displayNo: q.displayNo,
        kind: q.kind,
        answered: !!a,
        isCorrect: a ? a.correct : null,
        selectedKeys: a ? a.selected : [],
        userAnswer: a ? a.userAnswer : null,
        questionRevision: a ? q.revision : null,
        answeredAt: a ? '2026-12-21T00:05:00.000Z' : null,
      };
    });
  callMock.mockImplementation(async (name: string, args?: any) => {
    switch (name) {
      case 'get_settings':
        return { defaultMode: 'practice', defaultPracticeCount: 20 } as never;
      case 'list_sessions':
        return (opts.sessions ?? []) as never;
      case 'delete_practice_session':
        state.deletedSessions.push(args?.sessionId as string);
        return null as never;
      case 'start_practice':
        state.index = 0;
        lastFilter = args?.filter ?? {};
        return session({ filter: lastFilter }) as never;
      case 'get_next_question':
        return (pool[state.index] ?? null) as never;
      case 'get_session_sheet':
        return sheet() as never;
      case 'get_question': {
        return pool.find((q) => q.id === args.questionId) as never;
      }
      case 'submit_answer': {
        const q = pool.find((x) => x.id === args.questionId)!;
        let selected: string[] = [];
        let isCorrect: boolean;
        let userAnswer: string | null = null;
        if (q.kind === 'single_choice' || q.kind === 'multiple_choice' || q.kind === 'true_false') {
          selected = [...args.selectedKeys].map((k: string) => k.toUpperCase()).sort();
          const correct = [...q.correctKeys].sort();
          isCorrect = selected.length === correct.length && selected.every((k, i) => k === correct[i]);
        } else {
          isCorrect = args.selfCorrect === true;
          userAnswer = args.userAnswer ?? null;
        }
        state.attempts[q.id] = { selected, correct: isCorrect, userAnswer };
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
          userAnswer,
          wrongStatus: isCorrect ? 'none' : state.wrong.status,
          wrongCount: isCorrect ? 0 : state.wrong.count,
          duplicate: false,
          questionRevision: q.revision,
        };
        return res as never;
      }
      case 'resume_practice':
        return session({ filter: lastFilter }) as never;
      case 'get_question_meta': {
        const qid = args.questionId as string;
        const att = state.attempts[qid];
        const wrongStatus = att && !att.correct ? state.wrong.status : 'none';
        return { questionId: qid, tags: [], wrongStatus, wrongCount: att && !att.correct ? state.wrong.count : 0, lastWrongAt: null, reasonTags: [] } as never;
      }
      case 'set_question_tag':
        return null as never;
      case 'resolve_wrong_item':
        state.wrong.status = args.action === 'mastered' ? 'mastered' : args.action === 'remove' ? 'removed' : 'active';
        return null as never;
      default:
        return null as never;
    }
  });
  return state;
}

describe('PracticePage（刷题 + 答题卡 + 主观题）', () => {
  beforeEach(() => {
    callMock.mockReset();
  });

  it('单选/多选判分 → 计算分析题看参考答案自评 → 答题卡回看已答题目 → 完成', async () => {
    setupServer();
    renderWithApp(<PracticePage />, makeAppValue());

    expect(await screen.findByText('开始练习')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /开始 \/ 继续练习/ }));

    // 第 1 题（单选）+ 答题卡 3 个题号
    expect(await screen.findByText(/属于会计基本假设的是/)).toBeInTheDocument();
    // 练习中页头显示本次会话所属目录与章节
    expect(screen.getByText(/注册会计师 \/ 斯尔 \/ 会计 \//)).toBeInTheDocument();
    expect(screen.getByText('第一章 会计概述', { selector: '.session-scope-inline strong' })).toBeInTheDocument();
    expect(screen.getByText('答题卡')).toBeInTheDocument();
    // 未作答的题号也可点击（未提交当前题也能直接切过去查看/作答）
    expect(screen.getByRole('button', { name: /答题卡第 1 题，题 1\.1，单选题，未作答，当前题/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /答题卡第 2 题，题 1\.4，多选题，未作答/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /答题卡第 3 题，题 1\.16，计算分析题，未作答/ })).toBeEnabled();

    // 数字键 2 → 选中 B，Enter 提交
    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => expect(screen.getByRole('button', { name: /会计主体/ })).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('✓ 回答正确')).toBeInTheDocument();
    expect(screen.getByText('我的答案：B')).toBeInTheDocument();
    expect(screen.getByText('正确答案：B')).toBeInTheDocument();
    expect(screen.getByText(/会计基本假设包括会计主体、持续经营/)).toBeInTheDocument();
    // 答题卡第 1 题变为可回看的正确项
    const sheet1 = await screen.findByRole('button', { name: /答题卡第 1 题，题 1\.1，单选题，正确，点击回看/ });
    expect(sheet1).toBeEnabled();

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

    // 点答题卡第 1 题回看（只读），再点下一题回到当前题
    await userEvent.click(await screen.findByRole('button', { name: /答题卡第 1 题，题 1\.1，单选题，正确，点击回看/ }));
    expect(await screen.findByText('回看已答题目（只读）')).toBeInTheDocument();
    expect(screen.getByText(/属于会计基本假设的是/)).toBeInTheDocument();
    const nextBtn = await screen.findByRole('button', { name: /下一题 →/ });
    await userEvent.click(nextBtn);
    await waitFor(() => expect(screen.queryByText('回看已答题目（只读）')).toBeNull());
    expect(screen.getByText(/属于会计要素的有/)).toBeInTheDocument();
    expect(screen.getByText('✕ 回答错误')).toBeInTheDocument();

    // 再 Enter → 第 3 题（计算分析题）
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText(/甲公司对投资性房地产采用公允价值模式/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看参考答案' })).toBeInTheDocument();
    const input = screen.getByLabelText('我的答案');
    await userEvent.type(input, '借：投资性房地产 16000');
    await userEvent.click(screen.getByRole('button', { name: '查看参考答案' }));
    expect(await screen.findByText(/借：投资性房地产——成本 16 000/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /我做对了/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /我做错了/ })).toBeInTheDocument();

    // 自评做对
    await userEvent.click(screen.getByRole('button', { name: /我做对了/ }));
    expect(await screen.findByText('✓ 自评：做对了')).toBeInTheDocument();
    expect(screen.getByText('参考答案 / 解析')).toBeInTheDocument();
    expect(callMock).toHaveBeenCalledWith(
      'submit_answer',
      expect.objectContaining({ questionId: 'q3', selfCorrect: true, userAnswer: '借：投资性房地产 16000' }),
    );
    expect(await screen.findByRole('button', { name: /答题卡第 3 题，题 1\.16，计算分析题，自评正确，点击回看/ })).toBeEnabled();

    // Enter → 没有下一题 → 完成视图
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('本次练习完成')).toBeInTheDocument();
    expect(screen.getByText(/共 3 题，已答 3 题，正确 2 题/)).toBeInTheDocument();
    expect(screen.getAllByText(/正确率 66\.7%/).length).toBeGreaterThan(0);

    // 完成后仍可通过答题卡回看主观题（显示我的作答 + 参考答案）
    await userEvent.click(screen.getByRole('button', { name: /答题卡第 3 题，题 1\.16，计算分析题，自评正确，点击回看/ }));
    expect(await screen.findByText('回看已答题目（只读）')).toBeInTheDocument();
    expect(screen.getByText('我的作答（仅本机保存）')).toBeInTheDocument();
    expect(screen.getByText('借：投资性房地产 16000')).toBeInTheDocument();
    expect(screen.getAllByText('参考答案 / 解析').length).toBeGreaterThan(0);
  });

  it('计算分析题自评做错：自动加入错题集并可按错题处理', async () => {
    setupServer();
    renderWithApp(<PracticePage />, makeAppValue());
    await userEvent.click(await screen.findByRole('button', { name: /开始 \/ 继续练习/ }));
    await screen.findByText(/属于会计基本假设的是/);
    // 第 1 题答对
    fireEvent.keyDown(window, { key: '2' });
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByText('✓ 回答正确');
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByText(/属于会计要素的有/);
    // 第 2 题答对（A、B、D）
    fireEvent.keyDown(window, { key: '1' });
    fireEvent.keyDown(window, { key: '2' });
    fireEvent.keyDown(window, { key: '4' });
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByText('✓ 回答正确');
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByText(/甲公司对投资性房地产采用公允价值模式/);
    // 第 3 题：不写答案直接看参考答案，自评做错
    await userEvent.click(screen.getByRole('button', { name: '查看参考答案' }));
    await userEvent.click(await screen.findByRole('button', { name: /我做错了/ }));
    expect(await screen.findByText('✕ 自评：做错了')).toBeInTheDocument();
    expect(screen.getByText('错题状态：错题集中')).toBeInTheDocument();
    expect(screen.getByText(/已自动加入错题集/)).toBeInTheDocument();
    expect(callMock).toHaveBeenCalledWith('submit_answer', expect.objectContaining({ questionId: 'q3', selfCorrect: false, userAnswer: null }));
    expect(await screen.findByRole('button', { name: /答题卡第 3 题，题 1\.16，计算分析题，自评错误，点击回看，当前题/ })).toBeInTheDocument();
    // 已掌握移出
    await userEvent.click(screen.getByRole('button', { name: '已掌握，移出' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('resolve_wrong_item', { questionId: 'q3', action: 'mastered' }));
  });

  it('未选选项点击提交会提示，不调用 submit_answer', async () => {
    setupServer();
    const app = makeAppValue();
    renderWithApp(<PracticePage />, app);
    await userEvent.click(await screen.findByRole('button', { name: /开始 \/ 继续练习/ }));
    await screen.findByText(/属于会计基本假设的是/);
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

  it('练习记录显示所属目录与章节（学科 / 平台 / 科目 + 章节），无法定位时给出说明', async () => {
    const makeSession = (id: string, filter: SessionDto['filter'], over: Partial<SessionDto> = {}): SessionDto => ({
      id,
      mode: 'practice',
      filter,
      status: 'completed',
      currentIndex: 0,
      totalQuestions: 10,
      answeredCount: 0,
      correctCount: 0,
      createdAt: '2026-12-25T09:27:36.248Z',
      updatedAt: '2026-12-25T09:27:36.248Z',
      finishedAt: '2026-12-25T09:28:00.000Z',
      ...over,
    });
    setupServer({
      sessions: [
        makeSession('sa', { chapterId: 'ch1', includePending: false }, { status: 'active', finishedAt: null }),
        makeSession('sb', { chapterId: 'ch-gone', includePending: false }),
        makeSession('sc', { includePending: false }, { mode: 'random' }),
        makeSession('sd', { chapterId: 'ch1', includePending: false }, { status: 'abandoned' }),
      ],
    });
    renderWithApp(<PracticePage />, makeAppValue());
    expect(await screen.findByText('开始练习')).toBeInTheDocument();
    const table = await screen.findByRole('table');
    const withinTable = within(table);
    expect(withinTable.getByText('目录 / 章节')).toBeInTheDocument();
    // 有具体章节的会话：显示章节标题 + 学科 / 平台 / 科目 三级目录
    expect(withinTable.getByText('第一章 会计概述')).toBeInTheDocument();
    expect(withinTable.getByText('注册会计师 / 斯尔 / 会计')).toBeInTheDocument();
    // 章节已被删除：给出说明而不是空白
    expect(withinTable.getByText('（原章节已删除）')).toBeInTheDocument();
    // 未限定章节（如随机/错题全库）：显示「全部章节」
    expect(withinTable.getByText('全部章节')).toBeInTheDocument();
    // 默认隐藏已放弃的记录；勾选「显示已放弃」后才出现
    expect(withinTable.queryByText('已放弃')).toBeNull();
    expect(withinTable.getAllByRole('row')).toHaveLength(4); // 表头 + 3 条（进行中 + 已完成×2）
    await userEvent.click(screen.getByLabelText('显示已放弃'));
    expect(withinTable.getByText('已放弃')).toBeInTheDocument();
    expect(withinTable.getAllByRole('row')).toHaveLength(5);
  });

  it('练习记录可删除：确认后调用 delete_practice_session 并刷新列表', async () => {
    const base: SessionDto = {
      id: 's-old',
      mode: 'practice',
      filter: { chapterId: 'ch1', includePending: false },
      status: 'completed',
      currentIndex: 0,
      totalQuestions: 10,
      answeredCount: 10,
      correctCount: 8,
      createdAt: '2026-12-25T09:27:36.248Z',
      updatedAt: '2026-12-25T09:27:36.248Z',
      finishedAt: '2026-12-25T09:28:00.000Z',
    };
    const state = setupServer({ sessions: [base] });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderWithApp(<PracticePage />, makeAppValue());
    await screen.findByText('开始练习');
    await userEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('delete_practice_session', { sessionId: 's-old' }));
    expect(state.deletedSessions).toEqual(['s-old']);
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('未提交当前题也可以切换其他题目：点答题卡未答题号跳过去看，跳过本题/上一题可切回', async () => {
    setupServer();
    renderWithApp(<PracticePage />, makeAppValue());
    await userEvent.click(await screen.findByRole('button', { name: /开始 \/ 继续练习/ }));
    expect(await screen.findByText(/属于会计基本假设的是/)).toBeInTheDocument();

    // 当前题（Q1）还没作答：直接点答题卡第 3 题（未作答）→ 切到 Q3 作答视图
    await userEvent.click(screen.getByRole('button', { name: /答题卡第 3 题，题 1\.16，计算分析题，未作答/ }));
    expect(await screen.findByText(/甲公司对投资性房地产采用公允价值模式/)).toBeInTheDocument();
    expect(screen.queryByText('回看已答题目（只读）')).toBeNull();
    expect(screen.getByRole('button', { name: /答题卡第 3 题，题 1\.16，计算分析题，未作答/ })).toHaveAttribute('aria-current', 'true');

    // 跳过本题：从 Q3 绕回第 1 题（未作答）
    await userEvent.click(screen.getByRole('button', { name: '跳过本题 →' }));
    expect(await screen.findByText(/属于会计基本假设的是/)).toBeInTheDocument();

    // 再点答题卡第 2 题（未作答）→ 切到 Q2；「← 上一题」回到 Q1
    await userEvent.click(screen.getByRole('button', { name: /答题卡第 2 题，题 1\.4，多选题，未作答/ }));
    expect(await screen.findByText(/属于会计要素的有/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '← 上一题' }));
    expect(await screen.findByText(/属于会计基本假设的是/)).toBeInTheDocument();

    // 全程没有提交任何答案
    expect(callMock).not.toHaveBeenCalledWith('submit_answer', expect.anything());
  });

  it('判断题（正确/错误，自动判分）与简答题（查看参考答案后自评）都可正常刷题', async () => {
    setupServer({ pool: [q4tf, q5sa] });
    renderWithApp(<PracticePage />, makeAppValue());
    await userEvent.click(await screen.findByRole('button', { name: /开始 \/ 继续练习/ }));

    // 判断题：固定显示「正确 / 错误」两个选项，不显示 T/F 字母
    expect(await screen.findByText(/企业应当以权责发生制为基础/)).toBeInTheDocument();
    expect(screen.getByText('判断题')).toBeInTheDocument();
    const trueBtn = screen.getByRole('button', { name: /正确/ });
    const falseBtn = screen.getByRole('button', { name: /错误/ });
    expect(screen.queryByRole('button', { name: /^T$/ })).toBeNull();
    // 数字键 1 选中「正确」，Enter 提交 → 自动判分正确
    fireEvent.keyDown(window, { key: '1' });
    await waitFor(() => expect(trueBtn).toHaveAttribute('aria-pressed', 'true'));
    expect(falseBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/已选：正确/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('✓ 回答正确')).toBeInTheDocument();
    expect(screen.getByText('我的答案：正确')).toBeInTheDocument();
    expect(screen.getByText('正确答案：正确')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /答题卡第 1 题，题 2\.1，判断题，正确，点击回看/ })).toBeEnabled();

    // Enter 进入简答题：没有选项，写答案 → 查看参考答案 → 自评
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('简述会计基本假设的内容。')).toBeInTheDocument();
    expect(screen.getByText('简答题')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '查看参考答案' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('我的答案'), '会计主体、持续经营、会计分期、货币计量');
    await userEvent.click(screen.getByRole('button', { name: '查看参考答案' }));
    expect(await screen.findByText(/会计基本假设包括会计主体、持续经营/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /我做对了/ }));
    expect(await screen.findByText('✓ 自评：做对了')).toBeInTheDocument();
    expect(callMock).toHaveBeenCalledWith(
      'submit_answer',
      expect.objectContaining({ questionId: 'q5', selectedKeys: [], selfCorrect: true }),
    );
    expect(await screen.findByRole('button', { name: /答题卡第 2 题，题 2\.2，简答题，自评正确，点击回看/ })).toBeEnabled();
  });

  it('刷题页内嵌目录树默认选中上一次刷题的章节，开始练习按该章节筛选', async () => {
    const tree2 = sampleTree();
    const chapters = tree2.disciplines[0].platforms[0].subjects[0].materials[0].chapters;
    chapters.push({ ...chapters[0], id: 'ch2', title: '第二章 存货', sortIndex: 1, questionCount: 5, confirmedCount: 5, pendingCount: 0, jobCount: 0 });
    const sessionWith = (id: string, chapterId: string, updatedAt: string): SessionDto => ({
      id,
      mode: 'practice',
      filter: { chapterId, includePending: false },
      status: 'completed',
      currentIndex: 0,
      totalQuestions: 5,
      answeredCount: 5,
      correctCount: 4,
      createdAt: updatedAt,
      updatedAt,
      finishedAt: updatedAt,
    });
    // 最近一次练习的是第二章 存货（list_sessions 按更新时间倒序返回）
    setupServer({ sessions: [sessionWith('s-new', 'ch2', '2026-12-25T12:00:00.000Z'), sessionWith('s-old', 'ch1', '2026-12-24T12:00:00.000Z')] });
    renderWithApp(<PracticePage />, makeAppValue(tree2, { chapterId: null, materialId: null }));

    expect(await screen.findByText('选择章节（默认选中上一次刷题的章节）')).toBeInTheDocument();
    expect(screen.getByRole('tree', { name: '刷题选章节目录' })).toBeInTheDocument();
    // 默认展开上次练习章节所在的路径，其他层级折叠
    expect(screen.getByRole('button', { name: '收起学科 注册会计师' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '收起平台 斯尔' })).toBeInTheDocument();
    // 默认选中第二章 存货
    await waitFor(() => expect(screen.getByRole('button', { name: /第二章 存货/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByRole('button', { name: /第一章 会计概述/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/已选：/).textContent).toContain('第二章 存货');
    expect(screen.getByText(/已选：/).textContent).toContain('注册会计师 / 斯尔 / 会计');

    await userEvent.click(screen.getByRole('button', { name: /开始 \/ 继续练习/ }));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith(
        'start_practice',
        expect.objectContaining({ filter: expect.objectContaining({ chapterId: 'ch2' }), mode: 'practice' }),
      ),
    );
  });

  it('刷题页内嵌目录树可以改选其他章节或「不限章节」，折叠状态按层级切换', async () => {
    const tree2 = sampleTree();
    const chapters = tree2.disciplines[0].platforms[0].subjects[0].materials[0].chapters;
    chapters.push({ ...chapters[0], id: 'ch2', title: '第二章 存货', sortIndex: 1, questionCount: 5, confirmedCount: 5, pendingCount: 0, jobCount: 0 });
    setupServer(); // 没有练习记录 → 默认落到第一个有题目的章节
    renderWithApp(<PracticePage />, makeAppValue(tree2, { chapterId: null, materialId: null }));

    await waitFor(() => expect(screen.getByRole('button', { name: /第一章 会计概述/ })).toHaveAttribute('aria-pressed', 'true'));
    // 改选第二章 → 选中态切换
    await userEvent.click(screen.getByRole('button', { name: /第二章 存货/ }));
    expect(screen.getByRole('button', { name: /第二章 存货/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/已选：/).textContent).toContain('第二章 存货');
    // 收起学科 → 平台 / 章节全部隐藏；再展开恢复
    await userEvent.click(screen.getByRole('button', { name: '收起学科 注册会计师' }));
    expect(screen.queryByRole('button', { name: /第二章 存货/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '展开学科 注册会计师' }));
    expect(screen.getByRole('button', { name: /第二章 存货/ })).toBeInTheDocument();
    // 选「不限章节」
    await userEvent.click(screen.getByRole('button', { name: /不限章节（全部题目）/ }));
    expect(screen.getByRole('button', { name: /不限章节（全部题目）/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('已选：不限章节（按全部题目练习）')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /开始 \/ 继续练习/ }));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith(
        'start_practice',
        expect.objectContaining({ filter: expect.objectContaining({ chapterId: null }) }),
      ),
    );
  });
});
