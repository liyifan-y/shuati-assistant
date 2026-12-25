import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { ChapterStatDto, StatsDto } from '../../shared/contracts/domain';
import { formatPercent } from '../../shared/format';

interface StatSubjectGroup {
  key: string;
  subjectName: string;
  chapters: ChapterStatDto[];
}

interface StatPlatformGroup {
  key: string;
  platformName: string;
  subjects: StatSubjectGroup[];
}

interface StatDisciplineGroup {
  key: string;
  disciplineName: string;
  platforms: StatPlatformGroup[];
}

/** 章节所属目录：学科 / 平台 / 科目（按层级配色；缺字段的老数据自动跳过） */
function ScopePath({ c }: { c: ChapterStatDto }) {
  const parts = [c.disciplineName, c.platformName, c.subjectName].filter((x) => !!x && x.trim().length > 0);
  if (parts.length === 0) return null;
  return (
    <span className="scope-path">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && ' / '}
          <span className={`level-color-${i + 1}`}>{p}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** 按后端返回的目录顺序（学科 → 平台 → 科目）把章节整理成三级分组 */
function groupHierarchy(chapters: ChapterStatDto[]): StatDisciplineGroup[] {
  const discs: StatDisciplineGroup[] = [];
  for (const c of chapters) {
    const dKey = `${c.disciplineId ?? ''}|${c.disciplineName ?? ''}`;
    let d = discs.find((x) => x.key === dKey);
    if (!d) {
      d = { key: dKey, disciplineName: c.disciplineName || '未分类学科', platforms: [] };
      discs.push(d);
    }
    const pKey = `${c.platformId ?? ''}|${c.platformName ?? ''}`;
    let p = d.platforms.find((x) => x.key === pKey);
    if (!p) {
      p = { key: pKey, platformName: c.platformName || '未分类平台', subjects: [] };
      d.platforms.push(p);
    }
    const sKey = `${c.subjectName ?? ''}`;
    let s = p.subjects.find((x) => x.key === sKey);
    if (!s) {
      s = { key: sKey, subjectName: c.subjectName || '未分类科目', chapters: [] };
      p.subjects.push(s);
    }
    s.chapters.push(c);
  }
  return discs;
}

function tally(chapters: ChapterStatDto[]): { answered: number; wrong: number } {
  return {
    answered: chapters.reduce((n, c) => n + c.answeredCount, 0),
    wrong: chapters.reduce((n, c) => n + c.wrongCount, 0),
  };
}

function summaryText(chapters: ChapterStatDto[], unit: string): string {
  const t = tally(chapters);
  return `${unit} · 已做 ${t.answered} 题${t.wrong > 0 ? ` · 错题 ${t.wrong}` : ''}`;
}

/** 「有过做题记录」：已作答或错题集中有题，默认展开；其余默认折叠 */
function hasRecords(chapters: ChapterStatDto[]): boolean {
  const t = tally(chapters);
  return t.answered > 0 || t.wrong > 0;
}

function groupKeys(d: StatDisciplineGroup): string[] {
  const keys = [`d:${d.key}`];
  for (const p of d.platforms) {
    keys.push(`p:${d.key}/${p.key}`);
    for (const s of p.subjects) {
      keys.push(`s:${d.key}/${p.key}/${s.key}`);
    }
  }
  return keys;
}

export default function StatsPage() {
  const { toast } = useApp();
  const [stats, setStats] = useState<StatsDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [sortByWrong, setSortByWrong] = useState(false);
  /** 用户手动展开/折叠的覆盖项（key → 是否展开）；未覆盖的层级按「有没有做题记录」决定默认展开/折叠 */
  const [openOverrides, setOpenOverrides] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setStats(await call('get_stats'));
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => (stats ? groupHierarchy(stats.chapters) : []), [stats]);
  const groupSummary = useMemo(() => {
    let platforms = 0;
    let subjects = 0;
    for (const d of groups) {
      platforms += d.platforms.length;
      for (const p of d.platforms) subjects += p.subjects.length;
    }
    return { disciplines: groups.length, platforms, subjects };
  }, [groups]);

  const allKeys = useMemo(() => groups.flatMap(groupKeys), [groups]);

  const isOpen = useCallback(
    (key: string, has: boolean): boolean => (key in openOverrides ? openOverrides[key] : has),
    [openOverrides],
  );

  const toggleOpen = useCallback((key: string, has: boolean) => {
    setOpenOverrides((prev) => ({ ...prev, [key]: !(key in prev ? prev[key] : has) }));
  }, []);

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    for (const k of allKeys) next[k] = true;
    setOpenOverrides(next);
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const k of allKeys) next[k] = false;
    setOpenOverrides(next);
  };

  if (!stats) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="page-title">统计</div>
            <div className="page-sub">全局与章节正确率、错题分布。</div>
          </div>
        </div>
        <div className="empty">{loading ? '加载中…' : '暂无统计数据'}</div>
      </div>
    );
  }

  const chapters: ChapterStatDto[] = sortByWrong ? [...stats.chapters].sort((a, b) => b.wrongCount - a.wrongCount) : stats.chapters;

  /** 章节明细每行的统计列（分级视图 / 按错题数排序两种视图共用） */
  const statCells = (c: ChapterStatDto) => (
    <>
      <td>
        {c.questionCount}
        <span className="small muted">（{c.confirmedCount}）</span>
      </td>
      <td>{c.answeredCount}</td>
      <td>{c.correctCount}</td>
      <td style={{ minWidth: 110 }}>
        <div className="row">
          <span className="small" style={{ width: 44 }}>
            {formatPercent(c.correctRate)}
          </span>
          <div className="bar-track grow">
            <div
              className="bar-fill"
              style={{
                width: `${c.correctRate === null ? 0 : Math.round(c.correctRate * 100)}%`,
                background: c.correctRate !== null && c.correctRate < 0.6 ? 'var(--danger)' : undefined,
              }}
            />
          </div>
        </div>
      </td>
      <td>{c.wrongCount > 0 ? <span className="badge badge-red">{c.wrongCount}</span> : <span className="muted small">0</span>}</td>
    </>
  );

  const levelHeader = (
    key: string,
    has: boolean,
    levelClass: string,
    tag: string,
    title: string,
    summary: string,
    ariaLabel: string,
  ) => {
    const open = isOpen(key, has);
    return (
      <tr className={`stat-level-row ${levelClass} ${open ? 'is-open' : 'is-closed'}`}>
        <td colSpan={6}>
          <button
            type="button"
            className="stat-level-toggle"
            onClick={() => toggleOpen(key, has)}
            aria-expanded={open}
            aria-label={`${open ? '收起' : '展开'}${ariaLabel}`}
          >
            <span className="stat-caret" aria-hidden="true">
              {open ? '▾' : '▸'}
            </span>
            <span className="stat-lv-tag">{tag}</span>
            <span className="stat-level-title">{title}</span>
            <span className="small muted">{summary}</span>
            {!open && <span className="small muted stat-expand-hint">点击展开</span>}
          </button>
        </td>
      </tr>
    );
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">统计</div>
          <div className="page-sub">基于全部历史作答记录（含计算分析题/综合题/简答题自评；重复提交不重复计入）。正确率按作答次数计算。</div>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-value">{formatPercent(stats.correctRate)}</div>
          <div className="stat-label">总体正确率（{stats.totalAttempts} 次作答）</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{stats.uniqueAnswered}</div>
          <div className="stat-label">已作答题目（去重）</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{stats.confirmedQuestions}</div>
          <div className="stat-label">可练题目（已确认，总题 {stats.totalQuestions}）</div>
        </div>
        <div className="stat-card">
          <div className="stat-value" style={{ color: stats.wrongActive > 0 ? 'var(--danger)' : undefined }}>
            {stats.wrongActive}
          </div>
          <div className="stat-label">错题集中（待复习）</div>
        </div>
      </div>

      <div className="card mt-16">
        <div className="card-title">
          <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span>章节明细</span>
            <span className="small muted" style={{ fontWeight: 400 }}>
              {sortByWrong
                ? '按错题数排序（每行标注 学科 / 平台 / 科目）'
                : `按 一级学科 / 二级平台 / 三级科目 分级：${groupSummary.disciplines} 学科 · ${groupSummary.platforms} 平台 · ${groupSummary.subjects} 科目（可逐级展开 / 折叠，默认展开有做题记录的）`}
            </span>
          </span>
          <span className="row" style={{ gap: 8, flexShrink: 0 }}>
            {!sortByWrong && (
              <>
                <button type="button" className="btn btn-sm" onClick={expandAll}>
                  全部展开
                </button>
                <button type="button" className="btn btn-sm" onClick={collapseAll}>
                  全部折叠
                </button>
              </>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setSortByWrong((v) => !v)}>
              {sortByWrong ? '按目录层级' : '按错题数排序'}
            </button>
          </span>
        </div>
        {chapters.length === 0 ? (
          <div className="small muted">还没有章节与作答数据。</div>
        ) : (
          <table className="table stat-table">
            <thead>
              <tr>
                <th>目录 / 章节</th>
                <th>题目（已确认）</th>
                <th>已做</th>
                <th>正确</th>
                <th>正确率</th>
                <th>错题</th>
              </tr>
            </thead>
            <tbody>
              {sortByWrong
                ? chapters.map((c) => (
                    <tr key={c.chapterId}>
                      <td>
                        <div className="stat-chapter-title">{c.chapterTitle}</div>
                        <div className="small muted">
                          <ScopePath c={c} />
                        </div>
                      </td>
                      {statCells(c)}
                    </tr>
                  ))
                : groups.map((d) => {
                    const dChapters = d.platforms.flatMap((p) => p.subjects.flatMap((s) => s.chapters));
                    const dKey = `d:${d.key}`;
                    const dOpen = isOpen(dKey, hasRecords(dChapters));
                    return (
                      <Fragment key={d.key}>
                        {levelHeader(
                          dKey,
                          hasRecords(dChapters),
                          'stat-level-1',
                          '一级 · 学科',
                          d.disciplineName,
                          summaryText(dChapters, `${d.platforms.length} 个平台`),
                          `学科 ${d.disciplineName}`,
                        )}
                        {dOpen &&
                          d.platforms.map((p) => {
                            const pChapters = p.subjects.flatMap((s) => s.chapters);
                            const pKey = `p:${d.key}/${p.key}`;
                            const pOpen = isOpen(pKey, hasRecords(pChapters));
                            return (
                              <Fragment key={p.key}>
                                {levelHeader(
                                  pKey,
                                  hasRecords(pChapters),
                                  'stat-level-2',
                                  '二级 · 平台',
                                  p.platformName,
                                  summaryText(pChapters, `${p.subjects.length} 个科目`),
                                  `平台 ${d.disciplineName} / ${p.platformName}`,
                                )}
                                {pOpen &&
                                  p.subjects.map((s) => {
                                    const sKey = `s:${d.key}/${p.key}/${s.key}`;
                                    const sOpen = isOpen(sKey, hasRecords(s.chapters));
                                    return (
                                      <Fragment key={s.key}>
                                        {levelHeader(
                                          sKey,
                                          hasRecords(s.chapters),
                                          'stat-level-3',
                                          '三级 · 科目',
                                          s.subjectName,
                                          summaryText(s.chapters, `${s.chapters.length} 章`),
                                          `科目 ${p.platformName} / ${s.subjectName}`,
                                        )}
                                        {sOpen &&
                                          s.chapters.map((c) => (
                                            <tr key={c.chapterId} className="stat-chapter-row">
                                              <td>
                                                <div className="stat-chapter-title">{c.chapterTitle}</div>
                                              </td>
                                              {statCells(c)}
                                            </tr>
                                          ))}
                                      </Fragment>
                                    );
                                  })}
                              </Fragment>
                            );
                          })}
                      </Fragment>
                    );
                  })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
