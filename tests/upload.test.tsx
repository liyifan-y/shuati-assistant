import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { open } from '@tauri-apps/plugin-dialog';
import { call } from '../src/shared/api';
import type { CatalogueTree, InboxUploadDto } from '../src/shared/contracts/domain';
import { makeAppValue, renderWithApp, sampleTree } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import UploadPanel from '../src/features/import/UploadPanel';

const callMock = vi.mocked(call);
const openMock = vi.mocked(open);

function pendingUpload(over: Partial<InboxUploadDto> = {}): InboxUploadDto {
  return {
    id: 'up1',
    chapterId: 'ch1',
    chapterTitle: '第一章 会计概述',
    platformName: '斯尔',
    subjectName: '会计',
    questionFileName: '题目.pdf',
    questionStoredPath: 'inbox/up1/question_题目.pdf',
    questionByteSize: 2048,
    answerFileName: '答案.pdf',
    answerStoredPath: 'inbox/up1/answer_答案.pdf',
    answerByteSize: 4096,
    note: null,
    status: 'pending',
    createdAt: '2026-12-25T03:00:00.000Z',
    processedAt: null,
    ...over,
  };
}

describe('UploadPanel（题库页上传对话框）', () => {
  beforeEach(() => {
    callMock.mockReset();
    openMock.mockReset();
  });

  it('显示目标章节与两个 PDF 选择框，选齐后才能上传，上传后显示待解析记录并可刷新为已入库', async () => {
    let uploads: InboxUploadDto[] = [];
    callMock.mockImplementation(async (name: string, args?: any) => {
      if (name === 'list_inbox_uploads') {
        return (args?.chapterId === 'ch1' ? uploads : []) as never;
      }
      if (name === 'submit_inbox_upload') {
        uploads = [pendingUpload({ questionFileName: '题目册.pdf', answerFileName: '答案册.pdf' })];
        return uploads[0] as never;
      }
      return null as never;
    });
    openMock.mockResolvedValueOnce('D:/docs/题目册.pdf').mockResolvedValueOnce('D:/docs/答案册.pdf');

    const value = makeAppValue(sampleTree());
    renderWithApp(<UploadPanel />, value);

    // 标题与章节信息（不显示内部资料名）
    expect(screen.getAllByText('第一章 会计概述').length).toBeGreaterThan(0);
    expect(screen.getByText(/已有 3 题（已确认 2）/)).toBeInTheDocument();
    expect(screen.getByLabelText('目标科目')).toHaveValue('s1');
    expect(screen.getByLabelText('目标章节')).toHaveValue('ch1');

    const uploadBtn = screen.getByRole('button', { name: '上传到收件箱' });
    expect(uploadBtn).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: '选择题目的文件' }));
    expect(screen.getByText('题目册.pdf')).toBeInTheDocument();
    expect(uploadBtn).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: '选择答案的文件' }));
    expect(screen.getByText('答案册.pdf')).toBeInTheDocument();
    expect(uploadBtn).toBeEnabled();
    expect(screen.getByText(/将上传到：注册会计师 \/ 斯尔 \/ 会计 \/ 第一章 会计概述/)).toBeInTheDocument();

    await userEvent.click(uploadBtn);
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('submit_inbox_upload', {
        chapterId: 'ch1',
        questionPath: 'D:/docs/题目册.pdf',
        answerPath: 'D:/docs/答案册.pdf',
      }),
    );
    expect(value.toast).toHaveBeenCalledWith('已上传到收件箱，等待助手解析入库', 'success');
    expect(await screen.findByText(/已上传并等待解析入库/)).toBeInTheDocument();

    // 本章上传记录出现「待解析」
    const recordCard = screen.getByText('本章上传记录').closest('.card') as HTMLElement;
    expect(within(recordCard).getByText('待解析')).toBeInTheDocument();
    expect(within(recordCard).getByText(/题目册\.pdf/)).toBeInTheDocument();
    expect(within(recordCard).getByText(/答案册\.pdf/)).toBeInTheDocument();
    // 上传后表单被清空
    expect(screen.getByText('尚未选择题目册 PDF / Word')).toBeInTheDocument();
    expect(screen.getByText('尚未选择答案册 PDF / Word（含答案与解析）')).toBeInTheDocument();

    // 模拟助手处理完成：点刷新后显示「已入库」并刷新目录
    uploads = [pendingUpload({ status: 'done', processedAt: '2026-12-25T03:05:00.000Z', questionFileName: '题目册.pdf', answerFileName: '答案册.pdf' })];
    await userEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(await within(recordCard).findByText('已入库')).toBeInTheDocument();
    expect(value.reloadTree).toHaveBeenCalled();
  });

  it('只选题目未选答案时不允许上传，空名称提示且不调用后端', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async () => [] as never);
    openMock.mockResolvedValueOnce('D:/docs/only-q.pdf');
    const value = makeAppValue(sampleTree());
    renderWithApp(<UploadPanel />, value);
    await userEvent.click(screen.getByRole('button', { name: '选择题目的文件' }));
    expect(screen.getByText('only-q.pdf')).toBeInTheDocument();
    const uploadBtn = screen.getByRole('button', { name: '上传到收件箱' });
    expect(uploadBtn).toBeDisabled();
    await userEvent.click(uploadBtn);
    expect(callMock).not.toHaveBeenCalledWith('submit_inbox_upload', expect.anything());
  });

  it('目标科目 → 目标章节 两级选择：章节下拉只列当前科目的章节；切换科目清空章节等待重新选择', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async () => [] as never);
    const tree: CatalogueTree = sampleTree();
    // 给斯尔/税法(s3) 加一个章节，给斯尔/会计(s1) 再加一个章节，验证两级联动
    const p1 = tree.disciplines[0].platforms[0];
    const acc = p1.subjects.find((s) => s.id === 's1')!;
    acc.materials[0].chapters.push({
      id: 'ch1b',
      materialId: 'm1',
      title: '第二章 存货',
      pageStart: 4,
      pageEnd: 4,
      sortIndex: 1,
      questionCount: 5,
      confirmedCount: 5,
      pendingCount: 0,
      flaggedCount: 0,
      jobCount: 0,
    });
    const tax = p1.subjects.find((s) => s.id === 's3')!;
    tax.materials = [
      {
        id: 'm3',
        platformId: 'p1',
        subjectId: 's3',
        name: '税法练习',
        sortIndex: 0,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
        sources: [],
        chapters: [
          {
            id: 'ch9',
            materialId: 'm3',
            title: '第一章 税法总论',
            pageStart: 1,
            pageEnd: 10,
            sortIndex: 0,
            questionCount: 40,
            confirmedCount: 40,
            pendingCount: 0,
            flaggedCount: 0,
            jobCount: 0,
          },
        ],
      },
    ];
    const value = makeAppValue(tree, { chapterId: 'ch1', materialId: 'm1' });
    renderWithApp(<UploadPanel />, value);

    const subjectSelect = screen.getByLabelText('目标科目');
    const chapterSelect = screen.getByLabelText('目标章节');
    expect(subjectSelect).toHaveValue('s1');
    expect(chapterSelect).toHaveValue('ch1');
    // 科目下拉按 学科 / 平台 / 科目 标注，列出全部科目（暂无章节的科目可整本上传）
    expect(screen.getByRole('option', { name: '注册会计师 / 斯尔 / 会计（2 章）' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '注册会计师 / 斯尔 / 税法（1 章）' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '注册会计师 / 斯尔 / 审计（暂无章节，可整本上传）' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '注册会计师 / 东奥 / 会计（暂无章节，可整本上传）' })).toBeInTheDocument();
    // 章节下拉只列当前科目的章节
    expect(within(chapterSelect).getByRole('option', { name: '第一章 会计概述（3 题）' })).toBeInTheDocument();
    expect(within(chapterSelect).getByRole('option', { name: '第二章 存货（5 题）' })).toBeInTheDocument();
    expect(within(chapterSelect).queryByRole('option', { name: /税法总论/ })).toBeNull();

    // 切换章节：选中第二章（仍在同一资料容器 m1 下，无需重复设置 materialId）
    await userEvent.selectOptions(chapterSelect, 'ch1b');
    expect(value.setChapterId).toHaveBeenCalledWith('ch1b');
    expect(value.setMaterialId).not.toHaveBeenCalled();
    // 切换科目到 税法：只选中科目并清空原章节，由用户在第二级再选具体章节（不自动替选第一章）
    await userEvent.selectOptions(subjectSelect, 's3');
    expect(value.setSubjectId).toHaveBeenLastCalledWith('s3');
    expect(value.setChapterId).toHaveBeenLastCalledWith(null);
    expect(value.setMaterialId).toHaveBeenLastCalledWith(null);
  });
});
