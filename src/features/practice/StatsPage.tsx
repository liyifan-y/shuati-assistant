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

export default function StatsPage() {
  const { toast } = useApp();
  const [stats, setStats] = useState<StatsDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [sortByWrong, setSortByWrong] = useState(false);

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
  const maxWrong = Math.max(1, ...stats.chapters.map((c) => c.wrongCount));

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

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">统计</div>
          <div className="page-sub">基于全部历史作答记录（含计算分析题/综合题自评；重复提交不重复计入）。正确率按作答次数计算。</div>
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
          <span>错题 Top 章节</span>
          <span className="small muted">错题数降序</span>
        </div>
        {stats.topWrongChapters.length === 0 ? (
          <div className="small muted">还没有错题。做错的题会自动进入错题集。</div>
        ) : (
          stats.topWrongChapters.map((c, i) => (
            <div key={c.chapterId} className="row stat-top-row" style={{ marginBottom: 8 }}>
              <span className="small muted" style={{ width: 20 }}>
                {i + 1}
              </span>
              <div className="grow">
                <div className="tree-label">{c.chapterTitle}</div>
                <div className="small muted">
                  <ScopePath c={c} />
                </div>
              </div>
              <div className="bar-track" style={{ width: 120 }}>
                <div className="bar-fill red" style={{ width: `${Math.round((c.wrongCount / maxWrong) * 100)}%` }} />
              </div>
              <span className="small" style={{ width: 56, textAlign: 'right' }}>
                {c.wrongCount} 题
              </span>
            </div>
          ))
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span className="row" style={{ gap: 8 }}>
            <span>章节明细</span>
            <span className="small muted" style={{ fontWeight: 400 }}>
              {sortByWrong
                ? '按错题数排序（每行标注 学科 / 平台 / 科目）'
                : `按 一级学科 / 二级平台 / 三级科目 分级：${groupSummary.disciplines} 学科 · ${groupSummary.platforms} 平台 · ${groupSummary.subjects} 科目`}
            </span>
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setSortByWrong((v) => !v)}>
            {sortByWrong ? '按目录层级' : '按错题数排序'}
          </button>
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
                    return (
                      <Fragment key={d.key}>
                        <tr className="stat-level-row stat-level-1">
                          <td colSpan={6}>
                            <span className="stat-lv-tag">一级 · 学科</span>
                            <span className="stat-level-title">{d.disciplineName}</span>
                            <span className="small muted">{summaryText(dChapters, `${d.platforms.length} 个平台`)}</span>
                          </td>
                        </tr>
                        {d.platforms.map((p) => {
                          const pChapters = p.subjects.flatMap((s) => s.chapters);
                          return (
                            <Fragment key={p.key}>
                              <tr className="stat-level-row stat-level-2">
                                <td colSpan={6}>
                                  <span className="stat-lv-tag">二级 · 平台</span>
                                  <span className="stat-level-title">{p.platformName}</span>
                                  <span className="small muted">{summaryText(pChapters, `${p.subjects.length} 个科目`)}</span>
                                </td>
                              </tr>
                              {p.subjects.map((s) => (
                                <Fragment key={s.key}>
                                  <tr className="stat-level-row stat-level-3">
                                    <td colSpan={6}>
                                      <span className="stat-lv-tag">三级 · 科目</span>
                                      <span className="stat-level-title">{s.subjectName}</span>
                                      <span className="small muted">{summaryText(s.chapters, `${s.chapters.length} 章`)}</span>
                                    </td>
                                  </tr>
                                  {s.chapters.map((c) => (
                                    <tr key={c.chapterId} className="stat-chapter-row">
                                      <td>
                                        <div className="stat-chapter-title">{c.chapterTitle}</div>
                                      </td>
                                      {statCells(c)}
                                    </tr>
                                  ))}
                                </Fragment>
                              ))}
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
