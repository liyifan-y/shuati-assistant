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

function sampleStats(): StatsDto {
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
  return {
    totalQuestions: 70,
    confirmedQuestions: 70,
    totalAttempts: 6,
    uniqueAnswered: 3,
    correctRate: 4 / 6,
    wrongActive: 3,
    chapters: [acc1, acc2, tax1, dao1],
    topWrongChapters: [tax1, acc1],
  };
}

describe('StatsPage（统计：按一级学科 / 二级平台 / 三级科目 分级区分）', () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_stats') return sampleStats() as never;
      return null as never;
    });
  });

  it('章节明细按三级目录分级：一级学科行 → 二级平台行 → 三级科目行 → 章节行，层级颜色与汇总正确；错题 Top 显示彩色目录', async () => {
    renderWithApp(<StatsPage />, makeAppValue());
    expect(await screen.findByText('章节明细')).toBeInTheDocument();
    expect(screen.getByText(/按 一级学科 \/ 二级平台 \/ 三级科目 分级：1 学科 · 2 平台 · 3 科目/)).toBeInTheDocument();
    const table = screen.getByRole('table');

    // 一级 · 学科：1 行
    const l1 = [...table.querySelectorAll('tr.stat-level-1')];
    expect(l1).toHaveLength(1);
    expect(l1[0].textContent).toContain('一级 · 学科');
    expect(l1[0].textContent).toContain('注册会计师');
    expect(l1[0].textContent).toContain('2 个平台 · 已做 6 题 · 错题 5');

    // 二级 · 平台：斯尔、东奥 2 行
    const l2 = [...table.querySelectorAll('tr.stat-level-2')];
    expect(l2).toHaveLength(2);
    expect(l2[0].textContent).toContain('二级 · 平台');
    expect(l2[0].textContent).toContain('斯尔');
    expect(l2[0].textContent).toContain('2 个科目 · 已做 6 题 · 错题 5');
    expect(l2[1].textContent).toContain('东奥');
    expect(l2[1].textContent).toContain('1 个科目 · 已做 0 题');

    // 三级 · 科目：斯尔/会计、斯尔/税法、东奥/会计 3 行
    const l3 = [...table.querySelectorAll('tr.stat-level-3')];
    expect(l3).toHaveLength(3);
    expect(l3[0].textContent).toContain('三级 · 科目');
    expect(l3[0].textContent).toContain('会计');
    expect(l3[0].textContent).toContain('2 章 · 已做 4 题 · 错题 2');
    expect(l3[1].textContent).toContain('税法');
    expect(l3[1].textContent).toContain('1 章 · 已做 2 题 · 错题 3');
    expect(l3[2].textContent).toContain('会计');
    expect(l3[2].textContent).toContain('1 章 · 已做 0 题');

    // 完整行顺序：学科 → 平台 → 科目 → 章节；四个章节分别落在各自三级科目之后
    const rows = [...within(table).getAllByRole('rowgroup')[1].querySelectorAll('tr')];
    expect(rows.filter((r) => r.classList.contains('stat-level-1'))).toHaveLength(1);
    expect(rows.filter((r) => r.classList.contains('stat-level-2'))).toHaveLength(2);
    expect(rows.filter((r) => r.classList.contains('stat-level-3'))).toHaveLength(3);
    const chapterRows = rows.filter((r) => r.classList.contains('stat-chapter-row'));
    expect(chapterRows).toHaveLength(4);
    expect(chapterRows.map((r) => r.querySelector('.stat-chapter-title')?.textContent)).toEqual([
      '第一章 总论',
      '第二章 存货',
      '第一章 税法总论',
      '第一章 会计概述',
    ]);
    // 分级视图下章节行不再重复写目录（目录由上面的三级标题行表达）
    expect(chapterRows[0].textContent).not.toContain('注册会计师');

    // 错题 Top 章节：用三级颜色标注 学科 / 平台 / 科目
    const topCard = screen.getByText('错题 Top 章节').closest('.card') as HTMLElement;
    expect(within(topCard).getByText('第一章 税法总论')).toBeInTheDocument();
    const paths = [...topCard.querySelectorAll('.scope-path')].map((el) => el.textContent);
    expect(paths).toEqual(['注册会计师 / 斯尔 / 税法', '注册会计师 / 斯尔 / 会计']);
    const firstPath = topCard.querySelector('.scope-path') as HTMLElement;
    expect(firstPath.querySelector('.level-color-1')?.textContent).toBe('注册会计师');
    expect(firstPath.querySelector('.level-color-2')?.textContent).toBe('斯尔');
    expect(firstPath.querySelector('.level-color-3')?.textContent).toBe('税法');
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
    expect(table.querySelectorAll('tr.stat-level-3').length).toBe(3);
  });
});
