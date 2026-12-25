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

describe('StatsPage（统计：章节按 学科 / 平台 / 科目 区分，不再混在一起）', () => {
  beforeEach(() => {
    callMock.mockReset();
    callMock.mockImplementation(async (name: string) => {
      if (name === 'get_stats') return sampleStats() as never;
      return null as never;
    });
  });

  it('章节明细按目录分组：每个 学科 / 平台 / 科目 一条分组标题行，章列在其下；错题 Top 显示完整目录', async () => {
    renderWithApp(<StatsPage />, makeAppValue());
    expect(await screen.findByText('章节明细')).toBeInTheDocument();
    const table = screen.getByRole('table');
    const groupRows = [...table.querySelectorAll('tr.stat-group-row')].map((tr) => tr.textContent ?? '');
    expect(groupRows).toHaveLength(3);
    expect(groupRows[0]).toContain('注册会计师 / 斯尔 / 会计');
    expect(groupRows[0]).toContain('2 章 · 已做 4 题 · 错题 2');
    expect(groupRows[1]).toContain('注册会计师 / 斯尔 / 税法');
    expect(groupRows[1]).toContain('1 章 · 已做 2 题 · 错题 3');
    expect(groupRows[2]).toContain('注册会计师 / 东奥 / 会计');
    expect(groupRows[2]).toContain('1 章');

    // 章节行位于各自分组之内：会计分组下两个章节，税法分组下一个，东奥分组下一个
    const tbody = within(table).getAllByRole('rowgroup')[1];
    const rows = [...tbody.querySelectorAll('tr')];
    // rows 顺序：组头(0), 会计1(1), 会计2(2), 组头(3), 税法1(4), 组头(5), 东奥1(6)
    expect(rows.filter((r) => r.classList.contains('stat-group-row'))).toHaveLength(3);
    expect(rows[1].textContent).toContain('第一章 总论');
    expect(rows[2].textContent).toContain('第二章 存货');
    expect(rows[4].textContent).toContain('第一章 税法总论');
    expect(rows[6].textContent).toContain('第一章 会计概述');
    // 分组视图里章节行不再重复贴科目小字（目录在组标题行）
    expect(table.querySelectorAll('.stat-group-title').length).toBe(3);

    // 错题 Top 章节：每行用两行显示 章节 + 完整目录，能区分同名/不同科目章节
    const topCard = screen.getByText('错题 Top 章节').closest('.card') as HTMLElement;
    expect(within(topCard).getByText('第一章 税法总论')).toBeInTheDocument();
    expect(within(topCard).getByText('注册会计师 / 斯尔 / 税法')).toBeInTheDocument();
    expect(within(topCard).getByText('注册会计师 / 斯尔 / 会计')).toBeInTheDocument();
  });

  it('切换「按错题数排序」后不再分组，按错题数降序，且每行标注所属 学科 / 平台 / 科目', async () => {
    renderWithApp(<StatsPage />, makeAppValue());
    await screen.findByText('章节明细');
    await userEvent.click(screen.getByRole('button', { name: '按错题数排序' }));

    const table = screen.getByRole('table');
    expect(table.querySelectorAll('tr.stat-group-row').length).toBe(0);
    const rows = [...within(table).getAllByRole('rowgroup')[1].querySelectorAll('tr')];
    expect(rows).toHaveLength(4);
    // 错题最多的是 税法 第一章（3 题），其次是 会计 第一章（2 题）
    expect(rows[0].textContent).toContain('第一章 税法总论');
    expect(rows[0].textContent).toContain('注册会计师 / 斯尔 / 税法');
    expect(rows[1].textContent).toContain('第一章 总论');
    expect(rows[1].textContent).toContain('注册会计师 / 斯尔 / 会计');
    expect(rows[3].textContent).toContain('第一章 会计概述');
    expect(rows[3].textContent).toContain('注册会计师 / 东奥 / 会计');

    // 再点回到按目录分组
    await userEvent.click(screen.getByRole('button', { name: '按目录顺序' }));
    expect(table.querySelectorAll('tr.stat-group-row').length).toBe(3);
  });
});
