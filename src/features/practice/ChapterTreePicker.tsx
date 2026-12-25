import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { findChapterInTree } from '../../app/AppContext';
import type { CatalogueTree, PlatformNode, SubjectNode } from '../../shared/contracts/domain';

interface Props {
  tree: CatalogueTree | null;
  /** 选中的章节 id；null 表示「不限章节（全部题目）」 */
  selectedChapterId: string | null;
  onSelect: (chapterId: string | null) => void;
}

function chaptersOf(s: SubjectNode) {
  return s.materials.flatMap((m) => m.chapters);
}

function subjectChapterCount(s: SubjectNode): number {
  return chaptersOf(s).length;
}

function platformChapterCount(p: PlatformNode): number {
  return p.subjects.reduce((n, s) => n + subjectChapterCount(s), 0);
}

/** 把某个章节在目录中的祖先节点找出来（用于默认展开当前选中章节所在路径） */
function findAncestors(tree: CatalogueTree, chapterId: string): { disciplineId: string; platformId: string; subjectId: string } | null {
  for (const d of tree.disciplines) {
    for (const p of d.platforms) {
      for (const s of p.subjects) {
        for (const m of s.materials) {
          if (m.chapters.some((c) => c.id === chapterId)) {
            return { disciplineId: d.id, platformId: p.id, subjectId: s.id };
          }
        }
      }
    }
  }
  return null;
}

/**
 * 刷题页内嵌的「选章节」目录树：学科 → 平台 → 科目 → 章节（与题库页同一套层级配色）。
 * 仅用于选择练习范围：点章节即选中；顶部「不限章节」用于全库练习。
 * 默认只展开当前选中章节所在的那条路径，其余折叠，方便快速切换。
 */
export default function ChapterTreePicker({ tree, selectedChapterId, onSelect }: Props) {
  const [expandedDisciplines, setExpandedDisciplines] = useState<Set<string>>(() => new Set());
  const [expandedPlatforms, setExpandedPlatforms] = useState<Set<string>>(() => new Set());
  const [expandedSubjects, setExpandedSubjects] = useState<Set<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);

  // 选中章节（默认是上一次刷题的章节）位于长目录下方时，自动把目录滚动到它所在位置，避免看不到当前选中项
  useEffect(() => {
    if (!selectedChapterId) return;
    const timer = window.setTimeout(() => {
      const container = listRef.current;
      const el = container?.querySelector<HTMLElement>('.picker-chapter.selected');
      if (!container || !el) return;
      const cRect = container.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      if (eRect.top < cRect.top || eRect.bottom > cRect.bottom) {
        container.scrollTop += eRect.top - cRect.top - container.clientHeight / 2 + eRect.height / 2;
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedChapterId, tree, expandedDisciplines, expandedPlatforms, expandedSubjects]);

  // 选中章节变化（包括首次默认选中「上一次刷题的章节」）时，确保它所在的学科 / 平台 / 科目都展开
  useEffect(() => {
    if (!tree || !selectedChapterId) return;
    const loc = findAncestors(tree, selectedChapterId);
    if (!loc) return;
    setExpandedDisciplines((prev) => (prev.has(loc.disciplineId) ? prev : new Set(prev).add(loc.disciplineId)));
    setExpandedPlatforms((prev) => (prev.has(loc.platformId) ? prev : new Set(prev).add(loc.platformId)));
    setExpandedSubjects((prev) => (prev.has(loc.subjectId) ? prev : new Set(prev).add(loc.subjectId)));
  }, [tree, selectedChapterId]);

  const totalQuestions = useMemo(() => {
    if (!tree) return 0;
    let n = 0;
    for (const d of tree.disciplines) {
      for (const p of d.platforms) {
        for (const s of p.subjects) {
          for (const c of chaptersOf(s)) n += c.questionCount;
        }
      }
    }
    return n;
  }, [tree]);

  const selectedLoc = findChapterInTree(tree, selectedChapterId);

  const toggleInSet = (setter: Dispatch<SetStateAction<Set<string>>>, id: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSubject = (id: string) => {
    setExpandedSubjects((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="chapter-picker">
      {!tree || tree.disciplines.length === 0 ? (
        <div className="small muted" style={{ padding: 6 }}>
          还没有目录，请先到「题库」建学科 / 平台 / 科目 / 章节。
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`picker-all-btn ${selectedChapterId === null ? 'selected' : ''}`}
            aria-pressed={selectedChapterId === null}
            onClick={() => onSelect(null)}
          >
            <span className="picker-radio" aria-hidden="true" />
            <span>不限章节（全部题目）</span>
            <span className="tree-count">{totalQuestions} 题</span>
          </button>
          <div className="tree picker-tree" role="tree" aria-label="刷题选章节目录" ref={listRef}>
            {tree.disciplines.map((d) => {
              const dExpanded = expandedDisciplines.has(d.id);
              const dCount = d.platforms.reduce((n, p) => n + platformChapterCount(p), 0);
              return (
                <div key={d.id} className="tree-discipline">
                  <div className="tree-row">
                    <button
                      type="button"
                      className="tree-toggle"
                      onClick={() => toggleInSet(setExpandedDisciplines, d.id)}
                      aria-label={dExpanded ? `收起学科 ${d.name}` : `展开学科 ${d.name}`}
                      aria-expanded={dExpanded}
                    >
                      {dExpanded ? '▾' : '▸'}
                    </button>
                    <span className="tree-label" onClick={() => toggleInSet(setExpandedDisciplines, d.id)}>
                      {d.name}
                    </span>
                    <span className="tree-count">{dCount > 0 ? `${dCount} 章` : ''}</span>
                  </div>
                  {dExpanded &&
                    d.platforms.map((p) => {
                      const pExpanded = expandedPlatforms.has(p.id);
                      const pCount = platformChapterCount(p);
                      return (
                        <div key={p.id} className="tree-platform">
                          <div className="tree-row tree-platform-row">
                            <button
                              type="button"
                              className="tree-toggle"
                              onClick={() => toggleInSet(setExpandedPlatforms, p.id)}
                              aria-label={pExpanded ? `收起平台 ${p.name}` : `展开平台 ${p.name}`}
                              aria-expanded={pExpanded}
                            >
                              {pExpanded ? '▾' : '▸'}
                            </button>
                            <span className="tree-label" onClick={() => toggleInSet(setExpandedPlatforms, p.id)}>
                              {p.name}
                            </span>
                            <span className="tree-count">{pCount > 0 ? `${pCount} 章` : ''}</span>
                          </div>
                          {pExpanded &&
                            p.subjects.map((s) => {
                              const chapters = chaptersOf(s);
                              const expanded = expandedSubjects.has(s.id);
                              return (
                                <div key={s.id}>
                                  <div className="tree-row tree-subject">
                                    {chapters.length > 0 ? (
                                      <button
                                        type="button"
                                        className="tree-toggle"
                                        onClick={() => toggleSubject(s.id)}
                                        aria-label={expanded ? `收起科目 ${s.name}` : `展开科目 ${s.name}`}
                                        aria-expanded={expanded}
                                      >
                                        {expanded ? '▾' : '▸'}
                                      </button>
                                    ) : (
                                      <span className="tree-toggle-placeholder" aria-hidden="true" />
                                    )}
                                    <span
                                      className="tree-label"
                                      onClick={() => {
                                        if (chapters.length > 0) toggleSubject(s.id);
                                      }}
                                    >
                                      {s.name}
                                    </span>
                                    <span className="tree-count">{chapters.length > 0 ? `${chapters.length} 章` : '暂无章节'}</span>
                                  </div>
                                  {expanded &&
                                    chapters.map((ch) => {
                                      const selected = selectedChapterId === ch.id;
                                      const empty = ch.questionCount === 0;
                                      return (
                                        <div key={ch.id} className={`tree-row tree-chapter picker-chapter ${selected ? 'selected' : ''} ${empty ? 'is-empty' : ''}`}>
                                          <button
                                            type="button"
                                            className="picker-chapter-btn"
                                            onClick={() => onSelect(ch.id)}
                                            disabled={empty}
                                            aria-pressed={selected}
                                            title={empty ? `${ch.title}（暂无题目，先去题库上传入库）` : `选择 ${ch.title} 刷题`}
                                          >
                                            <span className="picker-radio" aria-hidden="true" />
                                            <span className="tree-label grow">{ch.title}</span>
                                            <span className="tree-count">{ch.questionCount > 0 ? `${ch.questionCount} 题` : '暂无题目'}</span>
                                          </button>
                                        </div>
                                      );
                                    })}
                                </div>
                              );
                            })}
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </div>
        </>
      )}
      <div className="picker-selected small muted">
        {selectedLoc ? (
          <>
            已选：<strong>{selectedLoc.chapter.title}</strong>（{selectedLoc.discipline.name} / {selectedLoc.platform.name} /{' '}
            {selectedLoc.subject.name}）
          </>
        ) : selectedChapterId === null ? (
          '已选：不限章节（按全部题目练习）'
        ) : (
          '已选章节已不存在，请重新选择'
        )}
      </div>
    </div>
  );
}
