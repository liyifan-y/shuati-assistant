import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { open } from '@tauri-apps/plugin-dialog';
import { call } from '../src/shared/api';
import type { CatalogueTree, InboxUploadDto } from '../src/shared/contracts/domain';
import { AppContext, useAppState } from '../src/app/AppContext';
import { sampleTree } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import CatalogPage from '../src/features/catalog/CatalogPage';
import { WHOLE_CHAPTER_TITLE } from '../src/features/import/UploadPanel';

const callMock = vi.mocked(call);
const openMock = vi.mocked(open);

function chapter(id: string, materialId: string, title: string, questionCount = 10) {
  return {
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
  };
}

/** 在 sampleTree 基础上给 斯尔/税法(s3) 加一个章节，给 斯尔/会计(s1) 再加一个章节；审计(s2) 保持 0 章节 */
function flowTree(): CatalogueTree {
  const t = sampleTree();
  const p1 = t.disciplines[0].platforms[0];
  const acc = p1.subjects.find((s) => s.id === 's1')!;
  acc.materials[0].chapters.push(chapter('ch1b', 'm1', '第二章 存货'));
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
      chapters: [chapter('ch9', 'm3', '第一章 税法总论')],
    },
  ];
  return t;
}

function pendingUpload(over: Partial<InboxUploadDto> = {}): InboxUploadDto {
  return {
    id: 'up-whole',
    chapterId: 'ch-ph',
    chapterTitle: WHOLE_CHAPTER_TITLE,
    platformName: '斯尔',
    subjectName: '审计',
    questionFileName: '审计题目.pdf',
    questionStoredPath: 'inbox/up-whole/question.pdf',
    questionByteSize: 1024,
    answerFileName: '审计答案.pdf',
    answerStoredPath: 'inbox/up-whole/answer.pdf',
    answerByteSize: 2048,
    note: null,
    status: 'pending',
    createdAt: '2026-12-25T08:00:00.000Z',
    processedAt: null,
    ...over,
  };
}

function Harness() {
  const state = useAppState();
  useEffect(() => {
    void state.reloadTree();
  }, []);
  return (
    <AppContext.Provider value={state}>
      <CatalogPage />
    </AppContext.Provider>
  );
}

describe('题库页真实状态闭环：目录选科目/章节 ↔ 上传对话框两级选择', () => {
  beforeEach(() => {
    callMock.mockReset();
    openMock.mockReset();
  });

  it('目录点科目 → 右侧目标科目同步、目标章节启用；目录/下拉点章节都能选中；切换科目清空章节', async () => {
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_catalogue_tree') return flowTree() as never;
      if (name === 'list_inbox_uploads') return [] as never;
      return null as never;
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole('tree', { name: '题库目录' })).toBeInTheDocument());
    // 打开软件默认目录全部折叠：先展开 注册会计师 → 斯尔（平台）才能看到科目
    await userEvent.click(await screen.findByRole('button', { name: '展开学科 注册会计师' }));
    await userEvent.click(await screen.findByRole('button', { name: '展开平台 斯尔' }));
    const tree = screen.getByRole('tree', { name: '题库目录' });
    const subjectSelect = screen.getByLabelText('目标科目') as HTMLSelectElement;
    const chapterSelect = screen.getByLabelText('目标章节') as HTMLSelectElement;

    // 初始未选任何科目/章节：章节下拉禁用，提示先选科目
    expect(subjectSelect.value).toBe('');
    expect(chapterSelect).toBeDisabled();

    // ① 点击左侧目录的科目「税法」：右侧目标科目立即同步，章节下拉启用但不替用户自动选章节
    await userEvent.click(within(tree).getByText('税法'));
    await waitFor(() => expect(subjectSelect.value).toBe('s3'));
    expect(within(tree).getByText('税法').closest('.tree-subject')).toHaveClass('selected');
    expect(chapterSelect).toBeEnabled();
    expect(chapterSelect.value).toBe('');
    expect(within(chapterSelect).getByRole('option', { name: '请选择章节…' })).toBeInTheDocument();
    expect(within(chapterSelect).getByRole('option', { name: '第一章 税法总论（10 题）' })).toBeInTheDocument();
    expect(screen.getByText('请选择要解析到哪一章')).toBeInTheDocument();
    expect(screen.getByText('注册会计师 / 斯尔 / 税法')).toBeInTheDocument();

    // ② 第二级选章节：标题切到该章
    await userEvent.selectOptions(chapterSelect, 'ch9');
    await waitFor(() => expect(chapterSelect.value).toBe('ch9'));
    expect(screen.getByText('第一章 税法总论', { selector: '.page-title' })).toBeInTheDocument();
    expect(within(tree).getByText('第一章 税法总论').closest('.tree-chapter')).toHaveClass('selected');

    // ③ 换科目「会计」：章节被清空（不自动落到第一章），等待重新选章节
    await userEvent.click(within(tree).getByText('会计'));
    await waitFor(() => expect(subjectSelect.value).toBe('s1'));
    expect(chapterSelect.value).toBe('');
    expect(screen.getByText('请选择要解析到哪一章')).toBeInTheDocument();
    expect(within(chapterSelect).getByRole('option', { name: '第一章 会计概述（3 题）' })).toBeInTheDocument();
    expect(within(chapterSelect).getByRole('option', { name: '第二章 存货（10 题）' })).toBeInTheDocument();

    // ④ 通过右侧下拉选章节也能选中
    await userEvent.selectOptions(chapterSelect, 'ch1b');
    await waitFor(() => expect(chapterSelect.value).toBe('ch1b'));
    expect(screen.getAllByText('第二章 存货').length).toBeGreaterThan(0);

    // ⑤ 右侧下拉切换回 税法：同样清空原章节
    await userEvent.selectOptions(subjectSelect, 's3');
    await waitFor(() => expect(subjectSelect.value).toBe('s3'));
    expect(chapterSelect.value).toBe('');
    expect(screen.getByText('请选择要解析到哪一章')).toBeInTheDocument();
  });

  it('暂无章节的空科目：默认「整本科目」→ 上传时自动建占位章节并提交收件箱，提示等待解析', async () => {
    callMock.mockImplementation(async (name: string, args?: any) => {
      if (name === 'get_catalogue_tree') return flowTree() as never;
      if (name === 'list_inbox_uploads') return [] as never;
      if (name === 'create_chapter_entry') {
        return { id: 'ch-ph', materialId: 'm-ph', title: args?.title, pageStart: 1, pageEnd: 1, sortIndex: 0 } as never;
      }
      if (name === 'submit_inbox_upload') return pendingUpload() as never;
      return null as never;
    });
    openMock.mockResolvedValueOnce('D:/docs/审计题目.pdf').mockResolvedValueOnce('D:/docs/审计答案.pdf');
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole('tree', { name: '题库目录' })).toBeInTheDocument());
    // 默认折叠：展开 注册会计师 → 斯尔 才能看到科目
    await userEvent.click(await screen.findByRole('button', { name: '展开学科 注册会计师' }));
    await userEvent.click(await screen.findByRole('button', { name: '展开平台 斯尔' }));
    const tree = screen.getByRole('tree', { name: '题库目录' });
    const subjectSelect = screen.getByLabelText('目标科目') as HTMLSelectElement;
    const chapterSelect = screen.getByLabelText('目标章节') as HTMLSelectElement;

    // 目录点击 0 章节的空科目「审计」
    await userEvent.click(within(tree).getByText('审计'));
    await waitFor(() => expect(subjectSelect.value).toBe('s2'));
    // 目标章节默认选中「整本科目」，并说明会按第X章自动分章
    expect(chapterSelect).toBeEnabled();
    expect(chapterSelect.value).toBe('__whole__');
    expect(within(chapterSelect).getByRole('option', { name: '整本科目（按 PDF 里的「第X章」自动分章入库）' })).toBeInTheDocument();
    expect(screen.getByText('整本科目（自动分章入库）')).toBeInTheDocument();
    expect(screen.getByText(/该科目下暂无题目：上传整本题目与答案文件/)).toBeInTheDocument();

    const uploadBtn = screen.getByRole('button', { name: '上传到收件箱' }) as HTMLButtonElement;
    expect(uploadBtn).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '选择题目的文件' }));
    await userEvent.click(screen.getByRole('button', { name: '选择答案的文件' }));
    expect(screen.getByText(/将上传到：注册会计师 \/ 斯尔 \/ 审计 \/ 整本科目（按「第X章」自动分章）/)).toBeInTheDocument();
    expect(uploadBtn).toBeEnabled();

    await userEvent.click(uploadBtn);
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('create_chapter_entry', {
        platformId: 'p1',
        subjectId: 's2',
        title: WHOLE_CHAPTER_TITLE,
      }),
    );
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('submit_inbox_upload', {
        chapterId: 'ch-ph',
        questionPath: 'D:/docs/审计题目.pdf',
        answerPath: 'D:/docs/审计答案.pdf',
      }),
    );
    expect(await screen.findByText(/已上传并等待解析入库/)).toBeInTheDocument();
    // 整本上传后刷新目录（让占位章节显示出来）
    expect(callMock.mock.calls.filter(([n]) => n === 'get_catalogue_tree').length).toBeGreaterThanOrEqual(2);
  });

  it('已有题目的科目不提供「整本科目」，必须在第二级选具体章节后才能上传', async () => {
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_catalogue_tree') return flowTree() as never;
      if (name === 'list_inbox_uploads') return [] as never;
      return null as never;
    });
    openMock.mockResolvedValueOnce('D:/docs/q.pdf').mockResolvedValueOnce('D:/docs/a.pdf');
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole('tree', { name: '题库目录' })).toBeInTheDocument());
    const subjectSelect = screen.getByLabelText('目标科目') as HTMLSelectElement;
    const chapterSelect = screen.getByLabelText('目标章节') as HTMLSelectElement;
    await userEvent.selectOptions(subjectSelect, 's3'); // 税法已有题
    await waitFor(() => expect(subjectSelect.value).toBe('s3'));
    expect(within(chapterSelect).queryByRole('option', { name: /整本科目/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '选择题目的文件' }));
    await userEvent.click(screen.getByRole('button', { name: '选择答案的文件' }));
    const uploadBtn = screen.getByRole('button', { name: '上传到收件箱' }) as HTMLButtonElement;
    // 未选章节时不能上传，并提示选择目标章节
    expect(uploadBtn).toBeDisabled();
    expect(screen.getByText('请选择目标章节')).toBeInTheDocument();
    await userEvent.selectOptions(chapterSelect, 'ch9');
    await waitFor(() => expect(uploadBtn).toBeEnabled());
  });
});
