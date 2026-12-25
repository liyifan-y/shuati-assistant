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

describe('CatalogPage（题库目录：学科 → 平台 → 科目 → 章节）', () => {
  it('目录按 学科 → 平台 → 科目 → 章节 展示，不露出资料层', async () => {
    callMock.mockReset();
    renderWithApp(<CatalogPage />, makeAppValue(sampleTree()));
    expect(screen.getByText('注册会计师')).toBeInTheDocument();
    expect(screen.getByText('中级会计职称')).toBeInTheDocument();
    expect(screen.getByText('斯尔')).toBeInTheDocument();
    // 默认展开有章节的学科与平台；该平台下所有科目（会计、审计、税法）与章节直接可见
    await waitFor(() => expect(screen.getAllByText('会计').length).toBeGreaterThan(0));
    expect(screen.getAllByText('审计').length).toBeGreaterThan(0);
    expect(screen.getByText('税法')).toBeInTheDocument();
    expect(screen.getAllByText('第一章 会计概述').length).toBeGreaterThan(0);
    // 没有章节的学科（中级会计职称）默认收起，不显示其平台
    expect(screen.queryByText('中级会计实务')).toBeNull();
    // 资料名「打好基础」只存在于数据底层，不在目录或右侧标题里出现
    expect(screen.queryByText('打好基础')).toBeNull();
    // 已确认计数
    expect(screen.getByText('2/3')).toBeInTheDocument();
    // 面板头显示章节总数
    expect(screen.getByText('1 个章节')).toBeInTheDocument();
  });

  it('点击章节同时选中章节、所属资料与所属科目', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null, chapterId: null, subjectId: null });
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByText('第一章 会计概述'))[0]);
    expect(value.setSubjectId).toHaveBeenCalledWith('s1');
    expect(value.setChapterId).toHaveBeenCalledWith('ch1');
    expect(value.setMaterialId).toHaveBeenCalledWith('m1');
  });

  it('未选章节时右侧仍显示上传对话框：先选目标科目，章节不自动替选，留给第二级明确选择', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null, chapterId: null, subjectId: null });
    renderWithApp(<CatalogPage />, value);
    expect(screen.getByText('选择科目与章节并上传题目与答案')).toBeInTheDocument();
    const subjectSelect = screen.getByLabelText('目标科目');
    const chapterSelect = screen.getByLabelText('目标章节');
    expect(subjectSelect).toHaveValue('');
    expect(chapterSelect).toBeDisabled();
    // 目标科目下拉按 学科 / 平台 / 科目 标注
    expect(screen.getByRole('option', { name: '注册会计师 / 斯尔 / 会计（1 章）' })).toBeInTheDocument();
    await userEvent.selectOptions(subjectSelect, 's1');
    expect(value.setSubjectId).toHaveBeenCalledWith('s1');
    // 不再自动落到第一章：清空章节，等用户在「目标章节」里选（或无题目的科目默认「整本科目」）
    expect(value.setChapterId).toHaveBeenCalledWith(null);
    expect(value.setMaterialId).toHaveBeenCalledWith(null);
  });

  it('目标科目列出全部科目（含暂无章节的空科目，可整本上传）；展开东奥后可在目录看到它自己的科目', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null, chapterId: null, subjectId: null });
    renderWithApp(<CatalogPage />, value);
    // 东奥 / 会计 没有章节，也出现在可选科目里（选中后可整本上传）
    expect(screen.getByRole('option', { name: '注册会计师 / 东奥 / 会计（暂无章节，可整本上传）' })).toBeInTheDocument();
    // 展开东奥后，在目录里能看到它的科目
    await userEvent.click(screen.getByRole('button', { name: '展开平台 东奥' }));
    expect(screen.getByRole('button', { name: '在 东奥 / 会计 下新建章节' })).toBeInTheDocument();
  });

  it('左侧目录点击科目名即可选中科目（不自动选章节、不收起章节）', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null, chapterId: null, subjectId: null });
    renderWithApp(<CatalogPage />, value);
    const tree = screen.getByRole('tree', { name: '题库目录' });
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
    await userEvent.click(within(tree).getByText('会计'));
    expect(value.setSubjectId).toHaveBeenCalledWith('s1');
    expect(value.setChapterId).toHaveBeenCalledWith(null);
    expect(value.setMaterialId).toHaveBeenCalledWith(null);
    // 选中科目后章节仍然展开可见
    expect(within(tree).getByText('第一章 会计概述')).toBeInTheDocument();
  });

  it('科目行有「＋章节」入口：输入时即时预览四级路径，「建」按钮随输入启用/禁用', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    const addButtons = await screen.findAllByTitle('在此科目下新建章节');
    await userEvent.click(addButtons[0]);
    const input = await screen.findByLabelText('新章节名称');
    const btn = screen.getByRole('button', { name: '建' });
    expect(btn).toBeDisabled();
    expect(screen.getByText('输入章节名后按 Enter 或点「建」创建；创建后在右侧上传该章题目与答案文件（PDF / Word）')).toBeInTheDocument();
    await userEvent.type(input, '第二章 存货');
    expect(btn).toBeEnabled();
    expect(screen.getByText('注册会计师 / 斯尔 / 会计 / 第二章 存货')).toBeInTheDocument();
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
    expect(value.toast).toHaveBeenCalledWith('章节已创建，请在右侧上传该章题目与答案文件', 'success');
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

  it('新建章节重名时通过 toast 提示后端错误，表单保留', async () => {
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
    expect(screen.getByLabelText('新章节名称')).toBeInTheDocument();
  });

  it('科目可以收起/展开章节：点科目名或箭头都能折叠，收起后章节隐藏', async () => {
    callMock.mockReset();
    renderWithApp(<CatalogPage />, makeAppValue(sampleTree()));
    const tree = screen.getByRole('tree', { name: '题库目录' });
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '收起科目 会计' })).toBeInTheDocument();

    await userEvent.click(within(tree).getByText('会计'));
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    expect(screen.getByRole('button', { name: '展开科目 会计' })).toBeInTheDocument();
    expect(within(tree).getAllByText('1 章').length).toBeGreaterThanOrEqual(2);

    await userEvent.click(screen.getByRole('button', { name: '展开科目 会计' }));
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
  });

  it('学科 / 平台可以收起展开；平台全部收起后，目录刷新不会把用户手动收起的平台重新展开', async () => {
    callMock.mockReset();
    const first = makeAppValue(sampleTree());
    const { rerender } = renderWithApp(<CatalogPage />, first);
    const tree = screen.getByRole('tree', { name: '题库目录' });
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();

    // 展开没有章节的学科（中级会计职称）→ 出现它自己的平台（斯尔）；再展开该平台出现它的科目
    await userEvent.click(screen.getByRole('button', { name: '展开学科 中级会计职称' }));
    const midDisc = screen.getByText('中级会计职称').closest('.tree-discipline') as HTMLElement;
    await userEvent.click(within(midDisc).getByRole('button', { name: '展开平台 斯尔' }));
    expect(await screen.findByText('中级会计实务')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '收起学科 中级会计职称' })).toBeInTheDocument();
    // 收起学科 → 平台/科目隐藏
    await userEvent.click(screen.getByRole('button', { name: '收起学科 中级会计职称' }));
    await waitFor(() => expect(screen.queryByText('中级会计实务')).toBeNull());

    // 收起斯尔平台（章节、科目隐藏）
    await userEvent.click(screen.getByRole('button', { name: '收起平台 斯尔' }));
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    expect(screen.queryByRole('button', { name: '在 斯尔 / 会计 下新建章节' })).toBeNull();
    // 模拟 reloadTree：同一个已挂载页面收到新的树对象（新引用），仍保持收起
    const fresh = makeAppValue(sampleTree());
    rerender(
      <AppContext.Provider value={fresh}>
        <CatalogPage />
      </AppContext.Provider>,
    );
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    expect(screen.queryByRole('button', { name: '收起科目 会计' })).toBeNull();
    // 再展开斯尔：科目和章节回来
    await userEvent.click(screen.getByRole('button', { name: '展开平台 斯尔' }));
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
  });

  it('两个平台都展开时，＋章节只出现在所点的那个平台科目下，并建到该平台（各自独立的科目 id）', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_chapter_entry') {
        return { id: 'ch9', materialId: 'm9', title: '第一章 总论', pageStart: 1, pageEnd: 1, sortIndex: 0 } as never;
      }
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click(await screen.findByRole('button', { name: '展开平台 东奥' }));
    await userEvent.click(screen.getByRole('button', { name: '在 东奥 / 会计 下新建章节' }));
    const inputs = await screen.findAllByLabelText('新章节名称');
    expect(inputs).toHaveLength(1);
    await userEvent.type(inputs[0], '第一章 总论');
    expect(screen.getByText('注册会计师 / 东奥 / 会计 / 第一章 总论')).toBeInTheDocument();
    expect(screen.queryByText('注册会计师 / 斯尔 / 会计 / 第一章 总论')).toBeNull();
    fireEvent.keyDown(inputs[0], { key: 'Enter' });
    await waitFor(() =>
      expect(callMock).toHaveBeenCalledWith('create_chapter_entry', { platformId: 'p2', subjectId: 's4', title: '第一章 总论' }),
    );
    await waitFor(() => expect(screen.queryByLabelText('新章节名称')).toBeNull());
    expect(callMock.mock.calls.filter(([n]) => n === 'create_chapter_entry')).toHaveLength(1);
  });

  it('学科可新增：＋ 学科 → 输入名称 → 保存调用 create_discipline', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click(screen.getByRole('button', { name: '＋ 学科' }));
    const input = await screen.findByLabelText('新学科名称');
    await userEvent.type(input, '税务师');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('create_discipline', { name: '税务师' }));
    expect(value.reloadTree).toHaveBeenCalled();
    expect(value.toast).toHaveBeenCalledWith('学科已创建', 'success');
  });

  it('在指定学科下新建平台：预览 学科 / 平台，提交带正确的 disciplineId', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async () => null as never);
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click(await screen.findByRole('button', { name: '在 注册会计师 下新建平台' }));
    const input = await screen.findByLabelText('新平台名称');
    expect(screen.getByRole('button', { name: '建' })).toBeDisabled();
    await userEvent.type(input, '正保');
    expect(screen.getByText('注册会计师 / 正保')).toBeInTheDocument();
    await userEvent.type(input, '{Enter}');
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('create_platform', { disciplineId: 'd1', name: '正保' }));
    expect(value.toast).toHaveBeenCalledWith('平台已创建', 'success');
  });

  it('在指定平台下新建科目：提交带正确的 platformId，不同平台互不影响', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async () => null as never);
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click(await screen.findByRole('button', { name: '在 斯尔 下新建科目' }));
    const input = await screen.findByLabelText('新科目名称');
    await userEvent.type(input, '公司战略');
    expect(screen.getByText('注册会计师 / 斯尔 / 公司战略')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '建' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('create_subject', { platformId: 'p1', name: '公司战略' }));
    expect(value.toast).toHaveBeenCalledWith('科目已创建', 'success');
  });

  it('学科 / 平台 / 科目行内删除都带确认并调用对应命令', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async () => null as never);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    const v1 = makeAppValue(sampleTree());
    const r1 = renderWithApp(<CatalogPage />, v1);
    await userEvent.click((await screen.findAllByTitle('删除科目'))[0]);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('delete_subject', { id: 's1' }));
    r1.unmount();

    const v2 = makeAppValue(sampleTree());
    const r2 = renderWithApp(<CatalogPage />, v2);
    await userEvent.click((await screen.findAllByTitle('删除平台'))[0]);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('delete_platform', { id: 'p1' }));
    r2.unmount();

    const v3 = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, v3);
    await userEvent.click(screen.getAllByTitle('删除学科')[1]);
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('delete_discipline', { id: 'd2' }));
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('后端校验错误通过 toast 提示（新建学科重名）', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_discipline') throw new ApiError({ code: 'conflict', userMessage: '学科名称已存在', retryable: false });
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click(screen.getByRole('button', { name: '＋ 学科' }));
    const input = await screen.findByLabelText('新学科名称');
    await userEvent.type(input, '注册会计师');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(value.toast).toHaveBeenCalledWith('学科名称已存在', 'error'));
  });
});
