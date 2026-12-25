import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import type { QuestionDto } from '../src/shared/contracts/domain';
import { makeAppValue, renderWithApp } from './helpers';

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
});
