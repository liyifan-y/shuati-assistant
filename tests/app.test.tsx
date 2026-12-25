import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import { THEME_STORAGE_KEY } from '../src/app/themes';
import { sampleTree } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import App from '../src/app/App';

const callMock = vi.mocked(call);

const stats = {
  totalQuestions: 12,
  confirmedQuestions: 8,
  totalAttempts: 30,
  uniqueAnswered: 6,
  correctRate: 0.8,
  wrongActive: 2,
  chapters: [
    {
      chapterId: 'ch1',
      chapterTitle: '第一章 会计概述',
      materialName: '打好基础',
      disciplineId: 'd1',
      disciplineName: '注册会计师',
      platformId: 'p1',
      platformName: '斯尔',
      subjectName: '会计',
      questionCount: 12,
      confirmedCount: 8,
      answeredCount: 8,
      correctCount: 6,
      correctRate: 0.75,
      wrongCount: 2,
    },
  ],
  topWrongChapters: [
    {
      chapterId: 'ch1',
      chapterTitle: '第一章 会计概述',
      materialName: '打好基础',
      disciplineId: 'd1',
      disciplineName: '注册会计师',
      platformId: 'p1',
      platformName: '斯尔',
      subjectName: '会计',
      questionCount: 12,
      confirmedCount: 8,
      answeredCount: 8,
      correctCount: 6,
      correctRate: 0.75,
      wrongCount: 2,
    },
  ],
};

describe('App 应用壳', () => {
  it('启动后加载目录树并展示五个导航入口（无 AI 解析/旧校对台）', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_catalogue_tree') return sampleTree() as never;
      if (name === 'list_sessions') return [] as never;
      if (name === 'get_stats') return stats as never;
      return null as never;
    });
    render(<App />);
    expect(screen.getByAltText('综合刷题助手')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const navButtons = within(nav).getAllByRole('button');
    expect(navButtons.map((b) => b.querySelector('.nav-label')?.textContent)).toEqual(['题库', '改题', '刷题', '统计', '设置']);
    // 刚打开软件：目录默认全部折叠，只看到一级学科，不显示平台 / 科目 / 章节
    await waitFor(() => expect(screen.getByText('注册会计师')).toBeInTheDocument());
    expect(screen.queryByText('斯尔')).toBeNull();
    expect(screen.queryByText('第一章 会计概述')).toBeNull();
    expect(callMock).toHaveBeenCalledWith('get_catalogue_tree');
    // 手动展开学科后才出现二级平台；再展开平台才出现科目与章节
    await userEvent.click(screen.getByRole('button', { name: '展开学科 注册会计师' }));
    expect(await screen.findByText('斯尔')).toBeInTheDocument();
    expect(screen.queryByText('第一章 会计概述')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '展开平台 斯尔' }));
    expect(await screen.findByText('会计')).toBeInTheDocument();
    expect(screen.getByText('第一章 会计概述')).toBeInTheDocument();
  });

  it('可在导航间切换：刷题 → 统计 → 设置', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_catalogue_tree') return sampleTree() as never;
      if (name === 'list_sessions') return [] as never;
      if (name === 'get_stats') return stats as never;
      if (name === 'get_settings')
        return {
          defaultProvider: 'volcengine',
          providers: [
            {
              provider: 'volcengine',
              label: '火山方舟（豆包）',
              baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
              model: 'doubao-seed-2-2-turbo-261215',
              apiKeyConfigured: false,
              visionCapable: true,
            },
          ],
          temperature: 0.1,
          timeoutSecs: 120,
          thinking: 'disabled',
          overlapPages: 1,
          maxRetries: 2,
          defaultMode: 'practice',
          defaultPracticeCount: 20,
          ocrConfidenceThreshold: 0.8,
          ocrMaxConcurrent: 1,
          ocrDpi: 150,
          backupDir: null,
          autoBackupOnStart: true,
          dataRoot: 'D:/data/cpa-study',
          pricePerMillionPromptYuan: 0.8,
          pricePerMillionCompletionYuan: 2.0,
          visionEnabled: true,
          ocrWorkerPath: null,
          appVersion: '0.1.0',
        } as never;
      if (name === 'get_app_info')
        return {
          dataRoot: 'D:/data/cpa-study',
          dbPath: 'D:/data/cpa-study/cpa-study.db',
          sourcesDir: 'D:/data/cpa-study/sources',
          backupDir: 'D:/data/cpa-study/backups',
          appVersion: '0.1.0',
          platform: 'windows-x86_64',
          ocrWorkerAvailable: true,
        } as never;
      if (name === 'list_backups') return [] as never;
      return null as never;
    });
    render(<App />);

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const navBtn = (label: string) => within(nav).getAllByRole('button').find((b) => b.querySelector('.nav-label')?.textContent === label)!;
    await userEvent.click(navBtn('刷题'));
    expect(await screen.findByText('开始练习')).toBeInTheDocument();

    await userEvent.click(navBtn('统计'));
    expect(await screen.findByText('总体正确率（30 次作答）')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getAllByText('第一章 会计概述').length).toBeGreaterThan(0);

    await userEvent.click(navBtn('设置'));
    expect(await screen.findByText('刷题默认')).toBeInTheDocument();
    expect(screen.queryByText('AI 解析')).toBeNull();
    expect(screen.queryByText('模型服务与 API Key')).toBeNull();
    expect(screen.getByText('D:/data/cpa-study/cpa-study.db')).toBeInTheDocument();
  });

  it('题库目录的展开/收起状态在切换模块后保持（回来不会被重新全部展开）', async () => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_catalogue_tree') return sampleTree() as never;
      if (name === 'list_sessions') return [] as never;
      if (name === 'get_stats') return stats as never;
      if (name === 'search_questions') return [] as never;
      return null as never;
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText('注册会计师')).toBeInTheDocument());
    // 默认折叠：先展开学科与平台
    await userEvent.click(screen.getByRole('button', { name: '展开学科 注册会计师' }));
    await userEvent.click(screen.getByRole('button', { name: '展开平台 斯尔' }));
    const tree = screen.getByRole('tree', { name: '题库目录' });
    expect(await within(tree).findByText('第一章 会计概述')).toBeInTheDocument();
    // 手动收起「斯尔」平台 → 目录里的章节隐藏
    await userEvent.click(screen.getByRole('button', { name: '收起平台 斯尔' }));
    await waitFor(() => expect(within(tree).queryByText('第一章 会计概述')).toBeNull());
    expect(screen.getByRole('button', { name: '展开平台 斯尔' })).toBeInTheDocument();

    // 切到其他模块再回来，目录仍然是收起状态（改题页会自动选中章节，但目录树不应被重新展开）
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const navBtn = (label: string) => within(nav).getAllByRole('button').find((b) => b.querySelector('.nav-label')?.textContent === label)!;
    await userEvent.click(navBtn('改题'));
    expect(await screen.findByText(/选择章节与题目/)).toBeInTheDocument();
    await userEvent.click(navBtn('题库'));
    await waitFor(() => expect(screen.getByText('斯尔')).toBeInTheDocument());
    const treeBack = screen.getByRole('tree', { name: '题库目录' });
    expect(within(treeBack).queryByText('第一章 会计概述')).toBeNull();
    expect(screen.getByRole('button', { name: '展开平台 斯尔' })).toBeInTheDocument();

    // 再展开能恢复
    await userEvent.click(screen.getByRole('button', { name: '展开平台 斯尔' }));
    expect(await within(treeBack).findByText('第一章 会计概述')).toBeInTheDocument();

    // 连学科也收起 → 切模块回来仍保持收起
    await userEvent.click(screen.getByRole('button', { name: '收起学科 注册会计师' }));
    await waitFor(() => expect(screen.queryByText('斯尔')).toBeNull());
    await userEvent.click(navBtn('统计'));
    await screen.findByText('章节明细');
    await userEvent.click(navBtn('题库'));
    await waitFor(() => expect(screen.getByText('注册会计师')).toBeInTheDocument());
    expect(screen.queryByText('斯尔')).toBeNull();
    expect(screen.getByRole('button', { name: '展开学科 注册会计师' })).toBeInTheDocument();
  });

  it('启动时从设置读取上次配色；在设置页切换配色会立即写到 <html data-theme>、缓存并保存', async () => {
    callMock.mockReset();
    const settings = {
      defaultProvider: 'volcengine',
      providers: [],
      temperature: 0.1,
      timeoutSecs: 120,
      thinking: 'disabled',
      overlapPages: 1,
      maxRetries: 2,
      defaultMode: 'practice',
      defaultPracticeCount: 20,
      uiTheme: 'tokyo_night',
      ocrConfidenceThreshold: 0.8,
      ocrMaxConcurrent: 1,
      ocrDpi: 150,
      backupDir: null,
      autoBackupOnStart: true,
      dataRoot: 'D:/data/cpa-study',
      pricePerMillionPromptYuan: 0.8,
      pricePerMillionCompletionYuan: 2.0,
      visionEnabled: true,
      ocrWorkerPath: null,
      appVersion: '0.3.7',
    };
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_catalogue_tree') return sampleTree() as never;
      if (name === 'list_sessions') return [] as never;
      if (name === 'get_stats') return stats as never;
      if (name === 'get_settings' || name === 'update_settings') return settings as never;
      if (name === 'get_app_info')
        return {
          dataRoot: 'D:/data/cpa-study',
          dbPath: 'D:/data/cpa-study/cpa-study.db',
          sourcesDir: 'D:/data/cpa-study/sources',
          backupDir: 'D:/data/cpa-study/backups',
          appVersion: '0.3.7',
          platform: 'windows-x86_64',
          ocrWorkerAvailable: true,
        } as never;
      if (name === 'list_backups') return [] as never;
      return null as never;
    });
    render(<App />);
    // 启动时以数据库设置里的主题为准（Tokyo Night），并同步到本地缓存
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('tokyo_night'));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('tokyo_night');

    const nav = screen.getByRole('navigation', { name: '主导航' });
    const navBtn = (label: string) => within(nav).getAllByRole('button').find((b) => b.querySelector('.nav-label')?.textContent === label)!;
    await userEvent.click(navBtn('设置'));
    const monokaiCard = await screen.findByRole('button', { name: '配色方案 Monokai' });
    await userEvent.click(monokaiCard);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('monokai'));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('monokai');
    expect(callMock).toHaveBeenCalledWith('update_settings', { patch: { uiTheme: 'monokai' } });
    expect(screen.getByRole('button', { name: '配色方案 Monokai' })).toHaveAttribute('aria-pressed', 'true');
  });
});
