import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import type { ChapterStatDto, StatsDto } from '../src/shared/contracts/domain';
import { makeAppValue, renderWithApp } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import StatsPage from '../src/features/practice/StatsPage';

const callMock = vi.mocked(call);

function stat(over: Partial<ChapterStatDto>): ChapterStatDto {
  return {
    chapterId: 'c1',
    chapterTitle: '第一章 总论',
    materialName: '会计练习',
    disciplineId: 'd1',
    disciplineName: '注册会计师',
    platformId: 'p1',
    platformName: '斯尔',
    subjectName: '会计',
    questionCount: 10,
    confirmedCount: 10,
    answeredCount: 0,
    correctCount: 0,
    correctRate: null,
    wrongCount: 0,
    ...over,
  };
}

function sampleChapters(): ChapterStatDto[] {
  const acc1 = stat({ chapterId: 'c1', chapterTitle: '第一章 总论', answeredCount: 4, correctCount: 3, correctRate: 0.75, wrongCount: 2 });
  const acc2 = stat({ chapterId: 'c2', chapterTitle: '第二章 存货', questionCount: 12, confirmedCount: 12 });
  const tax1 = stat({
    chapterId: 'c9',
    chapterTitle: '第一章 税法总论',
    subjectName: '税法',
    materialName: '税法练习',
    questionCount: 40,
    confirmedCount: 40,
    answeredCount: 2,
    correctCount: 1,
    correctRate: 0.5,
    wrongCount: 3,
  });
  const dao1 = stat({
    chapterId: 'c20',
    chapterTitle: '第一章 会计概述',
    platformId: 'p2',
    platformName: '东奥',
    subjectName: '会计',
    materialName: '东奥会计练习',
    questionCount: 8,
    confirmedCount: 8,
  });
  return [acc1, acc2, tax1, dao1];
}

function sampleStats(chapters: ChapterStatDto[] = sampleChapters()): StatsDto {
  const totalAttempts = chapters.reduce((n, c) => n + c.answeredCount, 0);
  const totalCorrect = chapters.reduce((n, c) => n + c.correctCount, 0);
  return {
    totalQuestions: 70,
    confirmedQuestions: 70,
    totalAttempts,
    uniqueAnswered: 3,
    correctRate: totalAttempts > 0 ? totalCorrect / totalAttempts : null,
    wrongActive: chapters.reduce((n, c) => n + c.wrongCount, 0),
    chapters,
    topWrongChapters: [...chapters].sort((a, b) => b.wrongCount - a.wrongCount).slice(0, 2),
  };
}

describe('StatsPage（统计：按一级学科 / 二级平台 / 三级科目 分级，可折叠展开）', () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_stats') return sampleStats() as never;
      return null as never;
    });
  });

  it('默认展开有做题记录的层级、折叠没有记录的层级；错题 Top 章节已移除', async () => {
    renderWithApp(<StatsPage />, makeAppValue());
    expect(await screen.findByText('章节明细')).toBeInTheDocument();
    expect(screen.getByText(/按 一级学科 \/ 二级平台 \/ 三级科目 分级：1 学科 · 2 平台 · 3 科目/)).toBeInTheDocument();
    // 错题 Top 章节卡片已删除
    expect(screen.queryByText('错题 Top 章节')).toBeNull();
    const table = screen.getByRole('table');

    // 一级 · 学科：有做题记录 → 默认展开，2 个平台都显示出来
    const l1 = [...table.querySelectorAll('tr.stat-level-1')];
    expect(l1).toHaveLength(1);
    expect(l1[0].textContent).toContain('注册会计师');
    expect(l1[0].textContent).toContain('2 个平台 · 已做 6 题 · 错题 5');
    const l2 = [...table.querySelectorAll('tr.stat-level-2')];
    expect(l2.map((r) => r.querySelector('.stat-level-title')?.textContent)).toEqual(['斯尔', '东奥']);
    expect(screen.getByRole('button', { name: '收起学科 注册会计师' })).toHaveAttribute('aria-expanded', 'true');

    // 二级 · 平台：斯尔有记录（展开），东奥 0 记录（默认折叠）
    expect(screen.getByRole('button', { name: '收起平台 注册会计师 / 斯尔' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '展开平台 注册会计师 / 东奥' })).toHaveAttribute('aria-expanded', 'false');
    // 三级 · 科目：只显示斯尔（有记录）的会计与税法；东奥/会计折叠未渲染
    const l3 = [...table.querySelectorAll('tr.stat-level-3')];
    expect(l3.map((r) => r.querySelector('.stat-level-title')?.textContent)).toEqual(['会计', '税法']);
    expect(l3[0].textContent).toContain('2 章 · 已做 4 题 · 错题 2');
    expect(l3[1].textContent).toContain('1 章 · 已做 2 题 · 错题 3');
    // 章节行只渲染展开的科目：会计两章 + 税法一章；东奥第一章不显示
    const chapterRows = () => [...table.querySelectorAll('tr.stat-chapter-row')];
    expect(chapterRows().map((r) => r.querySelector('.stat-chapter-title')?.textContent)).toEqual([
      '第一章 总论',
      '第二章 存货',
      '第一章 税法总论',
    ]);
    expect(screen.queryByText('第一章 会计概述')).toBeNull();

    // 展开东奥平台 → 出现 东奥/会计 科目行（0 记录默认折叠，不显示它的章节）
    await userEvent.click(screen.getByRole('button', { name: '展开平台 注册会计师 / 东奥' }));
    expect(screen.getByRole('button', { name: '展开科目 东奥 / 会计' })).toHaveAttribute('aria-expanded', 'false');
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(3);
    expect(screen.queryByText('第一章 会计概述')).toBeNull();
    // 展开 东奥/会计 科目 → 显示章节
    await userEvent.click(screen.getByRole('button', { name: '展开科目 东奥 / 会计' }));
    expect(screen.getByText('第一章 会计概述')).toBeInTheDocument();
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(4);
  });

  it('可逐级折叠 / 展开，也可一键全部折叠 / 全部展开', async () => {
    renderWithApp(<StatsPage />, makeAppValue());
    expect(await screen.findByText('章节明细')).toBeInTheDocument();
    const table = screen.getByRole('table');

    // 收起学科 → 只剩一级学科行
    await userEvent.click(screen.getByRole('button', { name: '收起学科 注册会计师' }));
    expect(table.querySelectorAll('tr.stat-level-2')).toHaveLength(0);
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(0);
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '展开学科 注册会计师' })).toHaveAttribute('aria-expanded', 'false');

    // 再展开学科 → 平台恢复，且之前默认展开的斯尔仍保持展开
    await userEvent.click(screen.getByRole('button', { name: '展开学科 注册会计师' }));
    expect(table.querySelectorAll('tr.stat-level-2')).toHaveLength(2);
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(2);
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(3);

    // 收起斯尔 / 会计 → 会计两章隐藏，税法章节和 东奥 平台行仍在
    await userEvent.click(screen.getByRole('button', { name: '收起科目 斯尔 / 会计' }));
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(1);
    expect(screen.queryByText('第一章 总论')).toBeNull();
    expect(screen.getByText('第一章 税法总论')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开科目 斯尔 / 会计' })).toHaveAttribute('aria-expanded', 'false');

    // 全部折叠 → 只剩一级学科行
    await userEvent.click(screen.getByRole('button', { name: '全部折叠' }));
    expect(table.querySelectorAll('tr.stat-level-1')).toHaveLength(1);
    expect(table.querySelectorAll('tr.stat-level-2')).toHaveLength(0);
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(0);
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(0);

    // 全部展开 → 4 个章节全部可见
    await userEvent.click(screen.getByRole('button', { name: '全部展开' }));
    expect(table.querySelectorAll('tr.stat-level-2')).toHaveLength(2);
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(3);
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(4);
    expect(screen.getByText('第一章 会计概述')).toBeInTheDocument();
  });

  it('完全没有做题记录的学科默认折叠：只显示一级学科行，逐级点开才看到下级', async () => {
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_stats') return sampleStats(sampleChapters().map((c) => ({ ...c, answeredCount: 0, correctCount: 0, correctRate: null, wrongCount: 0 }))) as never;
      return null as never;
    });
    renderWithApp(<StatsPage />, makeAppValue());
    expect(await screen.findByText('章节明细')).toBeInTheDocument();
    const table = screen.getByRole('table');
    // 默认只有一级学科 1 行，平台 / 科目 / 章节全部折叠
    expect(table.querySelectorAll('tr.stat-level-1')).toHaveLength(1);
    expect(table.querySelectorAll('tr.stat-level-2')).toHaveLength(0);
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(0);
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: '展开学科 注册会计师' }));
    expect(table.querySelectorAll('tr.stat-level-2')).toHaveLength(2);
    // 斯尔 0 记录 → 科目仍折叠
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: '展开平台 注册会计师 / 斯尔' }));
    expect(table.querySelectorAll('tr.stat-level-3')).toHaveLength(2);
    // 会计 0 记录 → 章节仍折叠
    expect(table.querySelectorAll('tr.stat-chapter-row')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: '展开科目 斯尔 / 会计' }));
    expect([...table.querySelectorAll('tr.stat-chapter-row .stat-chapter-title')].map((e) => e.textContent)).toEqual(['第一章 总论', '第二章 存货']);
  });

  it('切换「按错题数排序」后取消分级，按错题数降序，每行标注彩色目录；可切回「按目录层级」', async () => {
    renderWithApp(<StatsPage />, makeAppValue());
    await screen.findByText('章节明细');
    await userEvent.click(screen.getByRole('button', { name: '按错题数排序' }));

    const table = screen.getByRole('table');
    expect(table.querySelectorAll('tr.stat-level-1, tr.stat-level-2, tr.stat-level-3').length).toBe(0);
    const rows = [...within(table).getAllByRole('rowgroup')[1].querySelectorAll('tr')];
    expect(rows).toHaveLength(4);
    // 错题最多的是 税法 第一章（3 题），其次是 会计 第一章（2 题）
    expect(rows[0].textContent).toContain('第一章 税法总论');
    expect(rows[0].querySelector('.scope-path')?.textContent).toBe('注册会计师 / 斯尔 / 税法');
    expect(rows[0].querySelector('.level-color-3')?.textContent).toBe('税法');
    expect(rows[1].textContent).toContain('第一章 总论');
    expect(rows[1].querySelector('.scope-path')?.textContent).toBe('注册会计师 / 斯尔 / 会计');
    expect(rows[3].textContent).toContain('第一章 会计概述');
    expect(rows[3].querySelector('.scope-path')?.textContent).toBe('注册会计师 / 东奥 / 会计');

    await userEvent.click(screen.getByRole('button', { name: '按目录层级' }));
    expect(table.querySelectorAll('tr.stat-level-1').length).toBe(1);
    expect(table.querySelectorAll('tr.stat-level-2').length).toBe(2);
    // 回到分级视图：默认展开有记录的斯尔（2 个科目），东奥 0 记录仍折叠
    expect(table.querySelectorAll('tr.stat-level-3').length).toBe(2);
  });
});
