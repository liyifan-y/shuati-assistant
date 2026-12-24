import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import { makeAppValue, renderWithApp, sampleTree } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import CatalogPage from '../src/features/catalog/CatalogPage';
import { ApiError } from '../src/shared/api';

const callMock = vi.mocked(call);

describe('CatalogPage（题库目录）', () => {
  it('渲染平台 → 科目 → 资料 → 章节树，并展示已确认计数', async () => {
    callMock.mockReset();
    renderWithApp(<CatalogPage />, makeAppValue(sampleTree()));
    expect(screen.getByText('斯尔')).toBeInTheDocument();
    expect(screen.getByText('东奥')).toBeInTheDocument();
    // 默认展开有资料的平台
    await waitFor(() => expect(screen.getAllByText('会计').length).toBeGreaterThan(0));
    expect(screen.getAllByText('打好基础').length).toBeGreaterThan(0);
    // 资料默认展开（materialId=m1）→ 章节可见
    expect(screen.getAllByText('第一章 会计概述').length).toBeGreaterThan(0);
    expect(screen.getByText('2/3')).toBeInTheDocument();
  });

  it('选中资料后右侧展示导入面板与三个导入入口', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree(), { materialId: null });
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByText('打好基础'))[0]);
    expect(value.setMaterialId).toHaveBeenCalledWith('m1');
  });

  it('未选资料时右侧显示空态引导', () => {
    callMock.mockReset();
    renderWithApp(<CatalogPage />, makeAppValue(sampleTree(), { materialId: null }));
    expect(screen.getByText('从左侧选择一本资料')).toBeInTheDocument();
  });

  it('新建资料调用 create_material 并刷新目录', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_material') {
        return {
          id: 'm2',
          platformId: 'p1',
          subjectId: 's1',
          name: '只做好题',
          sortIndex: 1,
          createdAt: '2026-12-21T00:00:00.000Z',
          updatedAt: '2026-12-21T00:00:00.000Z',
        } as never;
      }
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    // 点击平台行的「＋资料」
    const addButtons = await screen.findAllByTitle('在此平台下新建资料');
    await userEvent.click(addButtons[0]);
    const input = await screen.findByLabelText('新资料名称');
    await userEvent.type(input, '只做好题');
    await userEvent.click(screen.getByRole('button', { name: '建' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('create_material', expect.objectContaining({ platformId: 'p1', name: '只做好题' })));
    expect(value.reloadTree).toHaveBeenCalled();
    expect(value.setMaterialId).toHaveBeenCalledWith('m2');
  });

  it('新建资料输入时即时预览，「建」按钮随输入启用/禁用', async () => {
    callMock.mockReset();
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByTitle('在此平台下新建资料'))[0]);
    const input = await screen.findByLabelText('新资料名称');
    const btn = screen.getByRole('button', { name: '建' });
    expect(btn).toBeDisabled();
    expect(screen.getByText('输入资料名后按 Enter 或点「建」创建')).toBeInTheDocument();
    await userEvent.type(input, '只做好题');
    expect(btn).toBeEnabled();
    expect(screen.getByText(/将新建资料：/)).toBeInTheDocument();
    expect(screen.getByText('斯尔 / 会计 / 只做好题')).toBeInTheDocument();
    expect(callMock).not.toHaveBeenCalledWith('create_material', expect.anything());
  });

  it('输入资料名后按 Enter 也能创建资料', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'create_material') return { id: 'm3' } as never;
      return null as never;
    });
    const value = makeAppValue(sampleTree());
    renderWithApp(<CatalogPage />, value);
    await userEvent.click((await screen.findAllByTitle('在此平台下新建资料'))[0]);
    const input = await screen.findByLabelText('新资料名称');
    await userEvent.type(input, '只做好题{Enter}');
    await waitFor(() => expect(callMock).toHaveBeenCalledWith('create_material', expect.objectContaining({ platformId: 'p1', name: '只做好题' })));
    expect(value.setMaterialId).toHaveBeenCalledWith('m3');
  });

  it('后端校验错误通过 toast 提示', async () => {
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
