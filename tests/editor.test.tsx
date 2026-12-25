import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import type { QuestionDto } from '../src/shared/contracts/domain';
import { makeAppValue, renderWithApp, sampleTree } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import QuestionEditPage from '../src/features/editor/QuestionEditPage';

const callMock = vi.mocked(call);

const single: QuestionDto = {
  id: 'q-single',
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
  explanation: '原解析',
  reviewStatus: 'confirmed',
  warnings: [],
  confidence: 1,
  sources: [
    { sourceId: 'src1', role: 'question', pageStart: 2, pageEnd: 2, excerpt: null },
    { sourceId: 'src2', role: 'answer', pageStart: 3, pageEnd: 3, excerpt: null },
  ],
  revision: 0,
  updatedAt: '2026-12-21T00:00:00.000Z',
};

const calc: QuestionDto = {
  ...single,
  id: 'q-calc',
  displayNo: '5.11',
  kind: 'calculation',
  stem: '甲公司对投资性房地产采用公允价值模式进行后续计量……\n要求：\n（1）编制会计分录。',
  options: [],
  correctKeys: [],
  explanation: '（1）借：投资性房地产——成本 16 000',
  sources: [{ sourceId: 'src1', role: 'question', pageStart: 25, pageEnd: 25, excerpt: null }],
};

describe('QuestionEditPage（改题：选题修改答案与解析）', () => {
  beforeEach(() => {
    callMock.mockReset();
  });

  it('选题修改单选答案与解析并保存，再选计算分析题修改参考答案', async () => {
    const store: QuestionDto[] = [structuredClone(single), structuredClone(calc)];
    callMock.mockImplementation(async (name: string, args?: any) => {
      if (name === 'search_questions') return store.map((q) => structuredClone(q)) as never;
      if (name === 'update_question_answer') {
        const q = store.find((x) => x.id === args.questionId)!;
        q.correctKeys = args.correctKeys;
        q.explanation = args.explanation;
        q.revision += 1;
        q.updatedAt = '2026-12-25T04:00:00.000Z';
        return structuredClone(q) as never;
      }
      return null as never;
    });
    const value = makeAppValue();
    renderWithApp(<QuestionEditPage />, value);

    // 左侧题目列表
    expect(await screen.findByRole('option', { name: /1\.1/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /5\.11/ })).toBeInTheDocument();
    expect(screen.getByText('题干（只读）')).toBeInTheDocument();
    expect(screen.getByText('正确答案')).toBeInTheDocument();
    // 当前答案 B 处于选中态，按钮初始禁用
    expect(screen.getByRole('button', { name: 'B' })).toHaveAttribute('aria-pressed', 'true');
    const saveBtn = screen.getByRole('button', { name: '保存答案与解析' });
    expect(saveBtn).toBeDisabled();
    expect(screen.getByText('已是最新')).toBeInTheDocument();

    // 点选 C 替换正确答案，修改解析
    await userEvent.click(screen.getByRole('button', { name: 'C' }));
    expect(screen.getByRole('button', { name: 'C' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'B' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('当前答案：C')).toBeInTheDocument();
    const explanation = screen.getByLabelText('题目解析');
    await userEvent.clear(explanation);
    await userEvent.type(explanation, '修改后的单选解析');
    expect(saveBtn).toBeEnabled();
    expect(screen.getByText('有未保存的修改')).toBeInTheDocument();

    await userEvent.click(saveBtn);
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('update_question_answer', {
        questionId: 'q-single',
        correctKeys: ['C'],
        explanation: '修改后的单选解析',
      }),
    );
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('已保存题 1.1 的答案与解析', 'success'));
    expect(screen.getByText('已是最新')).toBeInTheDocument();
    // 列表中仍保留（不回到待校对）
    expect(screen.getByRole('option', { name: /1\.1/ })).toBeInTheDocument();

    // 切换到计算分析题
    await userEvent.click(screen.getByRole('option', { name: /5\.11/ }));
    expect(await screen.findByLabelText('参考答案与解析')).toBeInTheDocument();
    expect(screen.queryByText('正确答案')).toBeNull();
    expect(screen.getByText(/没有选项答案/)).toBeInTheDocument();
    const subjInput = screen.getByLabelText('参考答案与解析');
    expect(subjInput).toHaveValue('（1）借：投资性房地产——成本 16 000');
    await userEvent.type(subjInput, '\n（2）公允价值变动 1 000');
    await userEvent.click(screen.getByRole('button', { name: '保存答案与解析' }));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('update_question_answer', {
        questionId: 'q-calc',
        correctKeys: [],
        explanation: '（1）借：投资性房地产——成本 16 000\n（2）公允价值变动 1 000',
      }),
    );
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('已保存题 5.11 的参考答案与解析', 'success'));
  });

  it('多选题少于 2 个答案时不调用后端并提示；题干搜索可筛选题目', async () => {
    const multi: QuestionDto = {
      ...single,
      id: 'q-multi',
      displayNo: '1.4',
      kind: 'multiple_choice',
      stem: '下列各项中，属于会计要素的有（  ）。',
      correctKeys: ['A', 'B'],
      explanation: '',
    };
    callMock.mockImplementation(async (name: string) => {
      if (name === 'search_questions') return [structuredClone(multi), structuredClone(calc)] as never;
      return null as never;
    });
    const value = makeAppValue();
    renderWithApp(<QuestionEditPage />, value);
    await screen.findByRole('option', { name: /1\.4/ });
    // 当前多选 A、B；取消 B → 只剩 1 个，保存被前端拦截
    await userEvent.click(screen.getByRole('button', { name: 'B' }));
    await userEvent.click(screen.getByRole('button', { name: '保存答案与解析' }));
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('多选题至少需要 2 个正确答案', 'error'));
    expect(callMock).not.toHaveBeenCalledWith('update_question_answer', expect.anything());

    // 搜索过滤
    await userEvent.type(screen.getByLabelText('搜索题目'), '投资性房地产');
    await waitFor(() => expect(screen.queryByRole('option', { name: /1\.4/ })).toBeNull());
    expect(screen.getByRole('option', { name: /5\.11/ })).toBeInTheDocument();
  });

  it('章节选择按 一级学科 → 二级平台 → 三级科目 → 四级章节 级联，切换上一级自动落到该分支第一章', async () => {
    const tree = sampleTree();
    const chapter = (id: string, materialId: string, title: string, questionCount: number) => ({
      id,
      materialId,
      title,
      pageStart: 1,
      pageEnd: 2,
      sortIndex: 0,
      questionCount,
      confirmedCount: questionCount,
      pendingCount: 0,
      flaggedCount: 0,
      jobCount: 0,
    });
    const base = { sortIndex: 0, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', sources: [] };
    // 斯尔 / 税法 一章；东奥 / 会计 一章；中级会计师 / 斯尔 / 中级会计实务 一章
    const p1 = tree.disciplines[0].platforms[0];
    const tax = p1.subjects.find((s) => s.id === 's3')!;
    tax.materials = [{ ...base, id: 'm3', platformId: 'p1', subjectId: 's3', name: '税法练习', chapters: [chapter('ch9', 'm3', '第一章 税法总论', 10)] }];
    const p2 = tree.disciplines[0].platforms[1];
    const daoAcc = p2.subjects.find((s) => s.id === 's4')!;
    daoAcc.materials = [{ ...base, id: 'm4', platformId: 'p2', subjectId: 's4', name: '东奥会计', chapters: [chapter('ch20', 'm4', '第一章 东奥会计', 8)] }];
    const p3 = tree.disciplines[1].platforms[0];
    const mid = p3.subjects[0];
    mid.materials = [{ ...base, id: 'm6', platformId: 'p3', subjectId: 's6', name: '中级会计实务', chapters: [chapter('ch30', 'm6', '第一章 中级总论', 6)] }];

    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => (name === 'search_questions' ? ([] as never) : (null as never)));
    const value = makeAppValue(tree, { chapterId: 'ch1', materialId: 'm1' });
    renderWithApp(<QuestionEditPage />, value);

    const disc = screen.getByLabelText('选择题学科');
    const plat = screen.getByLabelText('选择题平台');
    const subj = screen.getByLabelText('选择题科目');
    const chap = screen.getByLabelText('选择题章节');
    expect(screen.getByText('一级 · 学科')).toBeInTheDocument();
    expect(screen.getByText('二级 · 平台')).toBeInTheDocument();
    expect(screen.getByText('三级 · 科目')).toBeInTheDocument();
    expect(screen.getByText('四级 · 章节')).toBeInTheDocument();
    expect(disc).toHaveValue('d1');
    expect(plat).toHaveValue('p1');
    expect(subj).toHaveValue('s1');
    expect(chap).toHaveValue('ch1');
    // 平台下拉只列当前学科下有章节的平台（东奥无章节时不会出现）

    // 三级科目 → 税法：自动选中税法第一章
    await userEvent.selectOptions(subj, 's3');
    expect(value.setChapterId).toHaveBeenLastCalledWith('ch9');
    expect(value.setMaterialId).toHaveBeenLastCalledWith('m3');
    expect(chap).toHaveValue('ch9');
    expect(screen.getByRole('option', { name: '第一章 税法总论（10 题）' })).toBeInTheDocument();

    // 二级平台 → 东奥：自动落到东奥/会计第一章
    await userEvent.selectOptions(plat, 'p2');
    expect(value.setChapterId).toHaveBeenLastCalledWith('ch20');
    expect(value.setMaterialId).toHaveBeenLastCalledWith('m4');
    expect(subj).toHaveValue('s4');
    expect(chap).toHaveValue('ch20');
    expect(screen.getByRole('option', { name: '第一章 东奥会计（8 题）' })).toBeInTheDocument();

    // 一级学科 → 中级会计师：自动落到该学科/平台/科目第一章
    await userEvent.selectOptions(disc, 'd2');
    expect(value.setChapterId).toHaveBeenLastCalledWith('ch30');
    expect(value.setMaterialId).toHaveBeenLastCalledWith('m6');
    expect(plat).toHaveValue('p3');
    expect(subj).toHaveValue('s6');
    expect(chap).toHaveValue('ch30');
    expect(screen.getByRole('option', { name: '第一章 中级总论（6 题）' })).toBeInTheDocument();
  });

  it('判断题点选「正确 / 错误」保存 T/F；简答题按主观题编辑参考答案与解析', async () => {
    const tf: QuestionDto = {
      ...single,
      id: 'q-tf',
      displayNo: '2.1',
      kind: 'true_false',
      stem: '企业应当以权责发生制为基础进行会计确认、计量和报告。（  ）',
      options: [],
      correctKeys: ['T'],
      explanation: '判断题解析',
    };
    const sa: QuestionDto = {
      ...single,
      id: 'q-sa',
      displayNo: '2.2',
      kind: 'short_answer',
      stem: '简述会计基本假设的内容。',
      options: [],
      correctKeys: [],
      explanation: '会计基本假设包括会计主体、持续经营、会计分期和货币计量。',
    };
    const store: QuestionDto[] = [structuredClone(tf), structuredClone(sa)];
    callMock.mockImplementation(async (name: string, args?: any) => {
      if (name === 'search_questions') return store.map((q) => structuredClone(q)) as never;
      if (name === 'update_question_answer') {
        const q = store.find((x) => x.id === args.questionId)!;
        q.correctKeys = args.correctKeys;
        q.explanation = args.explanation;
        q.revision += 1;
        return structuredClone(q) as never;
      }
      return null as never;
    });
    const value = makeAppValue();
    renderWithApp(<QuestionEditPage />, value);

    await screen.findByRole('option', { name: /2\.1/ });
    if (!screen.queryByText('正确答案')) await userEvent.click(screen.getByRole('option', { name: /2\.1/ }));
    // 判断题：显示 正确 / 错误 两个按钮，初始答案为 T（正确）
    expect(screen.getByRole('button', { name: '正确' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '错误' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('当前答案：正确')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '错误' }));
    expect(screen.getByRole('button', { name: '错误' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '正确' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('当前答案：错误')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '保存答案与解析' }));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('update_question_answer', {
        questionId: 'q-tf',
        correctKeys: ['F'],
        explanation: '判断题解析',
      }),
    );
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('已保存题 2.1 的答案与解析', 'success'));

    // 简答题：没有选项，编辑参考答案与解析
    await userEvent.click(screen.getByRole('option', { name: /2\.2/ }));
    expect(await screen.findByLabelText('参考答案与解析')).toHaveValue('会计基本假设包括会计主体、持续经营、会计分期和货币计量。');
    expect(screen.getByText(/简答题没有选项答案/)).toBeInTheDocument();
    expect(screen.queryByText('正确答案')).toBeNull();
    await userEvent.type(screen.getByLabelText('参考答案与解析'), '\n补充：还包括记账本位币。');
    await userEvent.click(screen.getByRole('button', { name: '保存答案与解析' }));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('update_question_answer', {
        questionId: 'q-sa',
        correctKeys: [],
        explanation: '会计基本假设包括会计主体、持续经营、会计分期和货币计量。\n补充：还包括记账本位币。',
      }),
    );
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('已保存题 2.2 的参考答案与解析', 'success'));
  });
});
