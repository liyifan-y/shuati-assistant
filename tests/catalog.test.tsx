import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import { makeAppValue, renderWithApp, sampleTree } from './helpers';
import { AppContext } from '../src/app/AppContext';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import CatalogPage from '../src/features/catalog/CatalogPage';
import { ApiError } from '../src/shared/api';

const callMock = vi.mocked(call);

describe('CatalogPage（题库目录）', () => {
  it('目录按 平台 → 科目 → 章节 展示，不再露出资料层', async () => {
    callMock.mockReset();
    renderWithApp(<CatalogPage />, makeAppValue(sampleTree()));
    expect(screen.getByText('斯尔')).toBeInTheDocument();
    expect(screen.getByText('东奥')).toBeInTheDocument();
    // 默认展开有章节的平台；该平台下所有科目（会计、审计）与章节直接可见
    await waitFor(() => expect(screen.getAllByText('会计').length).toBeGreaterThan(0));
    expect(screen.getAllByText('审计').length).toBeGreaterThan(0);
    expect(screen.getAllByText('第一章 会计概述').length).toBeGreaterThan(0);
    // 资料名「打好基础」只存在于数据底层，不在目录或右侧标题里出现
    expect(screen.queryByText('打好基础')).toBeNull();
    // 已确认计数
    expect(screen.getByText('2/3')).toBeInTheDocument();
    // 面板头显示章节总数
    expect(screen.getByText('1 个章节')).toBeInTheDocument();
  });

  it('点击章节同时选中章节与所属资料', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null, chapterId: null });
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByText('第一章 会计概述'))[0]);
    expect(value.setChapterId).toHaveBeenCalledWith('ch1');
    expect(value.setMaterialId).toHaveBeenCalledWith('m1');
  });

  it('未选章节时右侧仍显示上传对话框，可通过「目标章节」下拉选择章节', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null, chapterId: null });
    renderWithApp(<CatalogPage />, value);
    expect(screen.getByText('选择章节并上传 PDF')).toBeInTheDocument();
    const select = screen.getByLabelText('目标章节');
    expect(select).toHaveValue('');
    await userEvent.selectOptions(select, 'ch1');
    expect(value.setChapterId).toHaveBeenCalledWith('ch1');
    expect(value.setMaterialId).toHaveBeenCalledWith('m1');
  });

  it('科目行有「＋章节」入口：输入时即时预览，「建」按钮随输入启用/禁用', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    const addButtons = await screen.findAllByTitle('在此科目下新建章节');
    await userEvent.click(addButtons[0]);
    const input = await screen.findByLabelText('新章节名称');
    const btn = screen.getByRole('button', { name: '建' });
    expect(btn).toBeDisabled();
    expect(screen.getByText('输入章节名后按 Enter 或点「建」创建；创建后在右侧上传该章题目与答案 PDF')).toBeInTheDocument();
    await userEvent.type(input, '第二章 存货');
    expect(btn).toBeEnabled();
    expect(screen.getByText('斯尔 / 会计 / 第二章 存货')).toBeInTheDocument();
    expect(callMock).not.toHaveBeenCalledWith('create_chapter_entry', expect.anything());
  });

  it('新建章节调用 create_chapter_entry，并自动选中新章节', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_chapter_entry') {
        return { id: 'ch2', materialId: 'm2', title: '第二章 存货', pageStart: 1, pageEnd: 1, sortIndex: 0 } as never;
      }
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByTitle('在此科目下新建章节'))[0]);
    const input = await screen.findByLabelText('新章节名称');
    await userEvent.type(input, '第二章 存货');
    await userEvent.click(screen.getByRole('button', { name: '建' }));
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('create_chapter_entry', { platformId: 'p1', subjectId: 's1', title: '第二章 存货' }),
    );
    expect(value.setChapterId).toHaveBeenCalledWith('ch2');
    expect(value.setMaterialId).toHaveBeenCalledWith('m2');
    expect(value.reloadTree).toHaveBeenCalled();
    expect(value.toast).toHaveBeenCalledWith('章节已创建，请在右侧上传该章题目与答案 PDF', 'success');
  });

  it('输入章节名后按 Enter 也能创建章节', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_chapter_entry') {
        return { id: 'ch3', materialId: 'm3', title: '第三章 固定资产', pageStart: 1, pageEnd: 1, sortIndex: 0 } as never;
      }
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByTitle('在此科目下新建章节'))[0]);
    const input = await screen.findByLabelText('新章节名称');
    await userEvent.type(input, '第三章 固定资产{Enter}');
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('create_chapter_entry', expect.objectContaining({ title: '第三章 固定资产' })),
    );
    expect(value.setChapterId).toHaveBeenCalledWith('ch3');
  });

  it('新建章节重名时通过 toast 提示后端错误', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_chapter_entry') {
        throw new ApiError({ code: 'conflict', userMessage: '该科目下已存在章节「第一章 会计概述」', retryable: false });
      }
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByTitle('在此科目下新建章节'))[0]);
    const input = await screen.findByLabelText('新章节名称');
    await userEvent.type(input, '第一章 会计概述{Enter}');
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('该科目下已存在章节「第一章 会计概述」', 'error'));
    // 失败时表单保留，方便修改
    expect(screen.getByLabelText('新章节名称')).toBeInTheDocument();
  });

  it('科目行可直接删除科目（带确认）', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async () => null as never);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const value = makeAppValue(sampleTree(), { chapterId: null, materialId: null });
    renderWithApp(<CatalogPage />, value);
    const deleteButtons = await screen.findAllByTitle('删除科目');
    await userEvent.click(deleteButtons[0]);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('delete_subject', { id: 's1' }));
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('科目可以收起/展开章节：点科目名或箭头都能折叠，收起后章节隐藏', async () => {
    callMock.mockReset();
    renderWithApp(<CatalogPage />, makeAppValue(sampleTree()));
    const tree = screen.getByRole('tree', { name: '题库目录' });
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
    // 有章节的科目带折叠箭头
    const collapseBtn = screen.getByRole('button', { name: '收起科目 会计' });
    expect(collapseBtn).toBeInTheDocument();

    await userEvent.click(within(tree).getByText('会计'));
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    expect(screen.getByRole('button', { name: '展开科目 会计' })).toBeInTheDocument();
    // 收起只是隐藏，计数仍在（平台行与科目行各一个「1 章」）
    expect(within(tree).getAllByText('1 章').length).toBeGreaterThanOrEqual(2);

    // 用箭头按钮再展开
    await userEvent.click(screen.getByRole('button', { name: '展开科目 会计' }));
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
  });

  it('平台全部收起后，目录刷新不会把用户手动收起的平台重新展开', async () => {
    callMock.mockReset();
    const first = makeAppValue(sampleTree());
    const { rerender } = renderWithApp(<CatalogPage />, first);
    const tree = screen.getByRole('tree', { name: '题库目录' });
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '收起平台 斯尔' }));
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    // 模拟 reloadTree：同一个已挂载页面收到新的树对象（新引用）
    const fresh = makeAppValue(sampleTree());
    rerender(
      <AppContext.Provider value={fresh}>
        <CatalogPage />
      </AppContext.Provider>,
    );
    // 仍保持收起，不会被自动展开
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    expect(screen.queryByRole('button', { name: '收起科目 会计' })).toBeNull();
  });

  it('两个平台都展开时，＋章节只出现在所点的那个平台科目下，并建到该平台', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_chapter_entry') {
        return { id: 'ch9', materialId: 'm9', title: '第一章 总论', pageStart: 1, pageEnd: 1, sortIndex: 0 } as never;
      }
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    // 展开东奥（p2）
    await userEvent.click(await screen.findByRole('button', { name: '展开平台 东奥' }));
    // 两个平台下各有一个「会计」，点击东奥的＋章节
    await userEvent.click(screen.getByRole('button', { name: '在 东奥 / 会计 下新建章节' }));
    // 只出现一个新建输入框（不会同时出现在斯尔的会计下）
    const inputs = await screen.findAllByLabelText('新章节名称');
    expect(inputs).toHaveLength(1);
    await userEvent.type(inputs[0], '第一章 总论');
    // 预览显示的是东奥
    expect(screen.getByText('东奥 / 会计 / 第一章 总论')).toBeInTheDocument();
    expect(screen.queryByText('斯尔 / 会计 / 第一章 总论')).toBeNull();
    fireEvent.keyDown(inputs[0], { key: 'Enter' });
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('create_chapter_entry', { platformId: 'p2', subjectId: 's1', title: '第一章 总论' }),
    );
    // 表单关闭，且只调用了一次
    await waitFor(() => expect(screen.queryByLabelText('新章节名称')).toBeNull());
    expect(callMock.mock.calls.filter(([n]) => n === 'create_chapter_entry')).toHaveLength(1);
  });

  it('后端校验错误通过 toast 提示（新建平台）', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_platform') throw new ApiError({ code: 'conflict', userMessage: '平台名称已存在', retryable: false });
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click(screen.getByRole('button', { name: '＋ 平台' }));
    const input = await screen.findByLabelText('新名称');
    await userEvent.type(input, '斯尔');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('平台名称已存在', 'error'));
  });
});
