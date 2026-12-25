import { useEffect, useRef, useState } from 'react';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { PlatformNode, SubjectNode } from '../../shared/contracts/domain';
import UploadPanel from '../import/UploadPanel';

type EditState = { kind: 'platform' | 'subject' | 'chapter'; id: string; platformId?: string; value: string } | null;
/** 正在新建章节的目标：平台 + 科目（科目在所有平台间共用同一套 id，必须连同平台一起区分） */
type AddChapterTarget = { platformId: string; subjectId: string };

/** 科目折叠状态按「平台:科目」记录，互不影响 */
const subjectKey = (platformId: string, subjectId: string) => `${platformId}:${subjectId}`;

/** 把某科目下的所有章节摊平：目录按 平台 → 科目 → 章节 展示，资料层由程序内部维护、不在界面露出 */
function chaptersOfSubject(s: SubjectNode) {
  return s.materials.flatMap((m) => m.chapters.map((chapter) => ({ chapter, material: m })));
}

function hasChapters(p: PlatformNode): boolean {
  return p.subjects.some((s) => s.materials.some((m) => m.chapters.length > 0));
}

export default function CatalogPage() {
  const app = useApp();
  const { tree, reloadTree, toast, materialId, setMaterialId, chapterId, setChapterId, setView, findChapter } = app;
  const [expandedPlatforms, setExpandedPlatforms] = useState<Set<string>>(new Set());
  const [collapsedSubjects, setCollapsedSubjects] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<EditState>(null);
  const [adding, setAdding] = useState<'platform' | 'subject' | null>(null);
  const [addingName, setAddingName] = useState('');
  const [addingChapterFor, setAddingChapterFor] = useState<AddChapterTarget | null>(null);
  const [newChapterTitle, setNewChapterTitle] = useState('');
  const [busy, setBusy] = useState(false);
  // 只在首次拿到目录树时自动展开有章节的平台；之后用户手动折叠（哪怕全部收起）不会被重新展开
  const didInitExpand = useRef(false);

  useEffect(() => {
    if (!tree || didInitExpand.current) return;
    didInitExpand.current = true;
    setExpandedPlatforms((prev) => {
      if (prev.size > 0) return prev;
      const next = new Set(prev);
      for (const p of tree.platforms) {
        if (hasChapters(p)) next.add(p.id);
      }
      return next;
    });
  }, [tree]);

  const allSubjects = tree?.platforms[0]?.subjects ?? [];

  const run = async (fn: () => Promise<unknown>, okMsg?: string): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      await reloadTree();
      if (okMsg) toast(okMsg, 'success');
      return true;
    } catch (e) {
      toast(errorMessage(e), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const togglePlatform = (id: string) => {
    setExpandedPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSubject = (platformId: string, subjectId: string) => {
    const key = subjectKey(platformId, subjectId);
    setCollapsedSubjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandSubject = (platformId: string, subjectId: string) => {
    const key = subjectKey(platformId, subjectId);
    setCollapsedSubjects((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  /** 点击某平台的某科目「＋章节」：只在该平台该科目下展开新建表单（再次点击关闭） */
  const openAddChapter = (platformId: string, subjectId: string) => {
    if (addingChapterFor && addingChapterFor.platformId === platformId && addingChapterFor.subjectId === subjectId) {
      setAddingChapterFor(null);
      return;
    }
    setAddingChapterFor({ platformId, subjectId });
    setNewChapterTitle('');
    expandSubject(platformId, subjectId);
  };

  const commitEdit = async () => {
    if (!editing) return;
    const value = editing.value.trim();
    if (!value) {
      setEditing(null);
      return;
    }
    const { kind, id } = editing;
    const ok = await run(async () => {
      if (kind === 'platform') await call('rename_platform', { id, name: value });
      else if (kind === 'subject') await call('rename_subject', { id, name: value });
      else await call('rename_chapter', { id, title: value });
    });
    if (ok) setEditing(null);
  };

  const commitAdd = async () => {
    if (!adding) return;
    const name = addingName.trim();
    if (!name) {
      toast('请先填写名称', 'error');
      return;
    }
    const ok = await run(async () => {
      if (adding === 'platform') await call('create_platform', { name });
      else await call('create_subject', { name });
    });
    if (ok) {
      setAdding(null);
      setAddingName('');
    }
  };

  const commitAddChapter = async (platformId: string, subjectId: string) => {
    const title = newChapterTitle.trim();
    if (!title) {
      toast('请先填写章节名称', 'error');
      return;
    }
    setBusy(true);
    try {
      const created = await call('create_chapter_entry', { platformId, subjectId, title });
      setChapterId(created.id);
      setMaterialId(created.materialId);
      setAddingChapterFor(null);
      setNewChapterTitle('');
      setExpandedPlatforms((prev) => new Set(prev).add(platformId));
      expandSubject(platformId, subjectId);
      await reloadTree();
      toast('章节已创建，请在右侧上传该章题目与答案 PDF', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const moveInList = async (kind: 'platform' | 'subject', ids: string[], id: string, dir: -1 | 1) => {
    const idx = ids.indexOf(id);
    const swap = idx + dir;
    if (idx < 0 || swap < 0 || swap >= ids.length) return;
    const next = [...ids];
    [next[idx], next[swap]] = [next[swap], next[idx]];
    await run(async () => {
      if (kind === 'platform') await call('reorder_platforms', { ids: next });
      else await call('reorder_subjects', { ids: next });
    });
  };

  const deletePlatform = async (p: PlatformNode) => {
    if (!window.confirm(`删除平台「${p.name}」？（仅当平台下没有任何章节时可删除）`)) return;
    await run(() => call('delete_platform', { id: p.id }));
  };
  const deleteSubject = async (s: SubjectNode) => {
    if (!window.confirm(`删除科目「${s.name}」？（仅当该科目下没有任何章节时可删除，请先删除该科目下的章节）`)) return;
    const selected = findChapter(chapterId);
    const ok = await run(() => call('delete_subject', { id: s.id }), '科目已删除');
    if (ok && selected && selected.material.subjectId === s.id) {
      setChapterId(null);
      setMaterialId(null);
    }
  };
  const deleteChapter = async (chapterIdToDelete: string, title: string, belongsMaterialId: string, materialChapterCount: number) => {
    if (!window.confirm(`删除章节「${title}」？该章节的题目、作答记录、错题与上传记录将一并删除（已入库题目的 PDF 若只属于本章也会清理），且不可恢复。`)) return;
    const ok = await run(() => call('delete_chapter', { id: chapterIdToDelete }), '章节已删除');
    if (ok) {
      if (chapterId === chapterIdToDelete) setChapterId(null);
      if (materialId === belongsMaterialId && materialChapterCount <= 1) setMaterialId(null);
      if (addingChapterFor) setAddingChapterFor(null);
    }
  };

  const editorInput = editing ? (
    <input
      className="input input-sm grow"
      autoFocus
      value={editing.value}
      onChange={(e) => setEditing({ ...editing, value: e.target.value })}
      onBlur={() => void commitEdit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void commitEdit();
        if (e.key === 'Escape') setEditing(null);
      }}
      aria-label="重命名输入"
    />
  ) : null;

  const platformIds = tree?.platforms.map((p) => p.id) ?? [];
  const subjectIds = allSubjects.map((s) => s.id);
  const totalChapters = tree
    ? tree.platforms.reduce((n, p) => n + p.subjects.reduce((k, s) => k + chaptersOfSubject(s).length, 0), 0)
    : 0;
  const newChapterTitleTrimmed = newChapterTitle.trim();

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">题库</div>
          <div className="page-sub">平台 → 科目 → 章节，适用于任意考试。在科目下新建章节，在右侧上传该章题目与答案 PDF，由助手解析入库后即可刷题。</div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setAdding('subject'); setAddingName(''); }}>
            ＋ 科目
          </button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setAdding('platform'); setAddingName(''); }}>
            ＋ 平台
          </button>
        </div>
      </div>

      {adding && (
        <div className="banner banner-info row">
          <span>{adding === 'platform' ? '新平台名称：' : '新科目名称：'}</span>
          <input
            className="input input-sm"
            style={{ maxWidth: 240 }}
            autoFocus
            value={addingName}
            onChange={(e) => setAddingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitAdd();
              if (e.key === 'Escape') setAdding(null);
            }}
            aria-label="新名称"
          />
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void commitAdd()}>
            保存
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setAdding(null)}>
            取消
          </button>
        </div>
      )}

      <div className="catalog-layout">
        <div className="card tree-panel">
          <div className="card-title">
            <span>目录</span>
            <span className="small muted">{tree ? `${totalChapters} 个章节` : ''}</span>
          </div>
          {!tree && <div className="small muted">加载中…</div>}
          {tree && (
            <div className="tree" role="tree" aria-label="题库目录">
              {totalChapters === 0 && (
                <div className="small muted" style={{ padding: '2px 6px 8px', lineHeight: 1.6 }}>
                  还没有章节：点开平台，把鼠标移到科目上，点右侧「＋章节」新建。其他考试也可以先点右上角「＋平台」「＋科目」建立分类，例如 斯尔 → 会计 → 第一章 总论，或 粉笔 → 行测 → 言语理解。
                </div>
              )}
              {tree.platforms.map((p) => {
                const expanded = expandedPlatforms.has(p.id);
                const platformChapterCount = p.subjects.reduce((k, s) => k + chaptersOfSubject(s).length, 0);
                return (
                  <div key={p.id} className="tree-platform">
                    <div className="tree-row">
                      <button
                        type="button"
                        className="tree-toggle"
                        onClick={() => togglePlatform(p.id)}
                        aria-label={expanded ? `收起平台 ${p.name}` : `展开平台 ${p.name}`}
                        aria-expanded={expanded}
                      >
                        {expanded ? '▾' : '▸'}
                      </button>
                      {editing?.kind === 'platform' && editing.id === p.id ? (
                        editorInput
                      ) : (
                        <span
                          className="tree-label"
                          onClick={() => togglePlatform(p.id)}
                          onDoubleClick={() => setEditing({ kind: 'platform', id: p.id, value: p.name })}
                          title="双击重命名"
                        >
                          {p.name}
                        </span>
                      )}
                      <span className="tree-count">{platformChapterCount > 0 ? `${platformChapterCount} 章` : ''}</span>
                      <span className="row-actions">
                        <button type="button" className="icon-btn" title="重命名平台" onClick={() => setEditing({ kind: 'platform', id: p.id, value: p.name })}>
                          改名
                        </button>
                        <button type="button" className="icon-btn" title="上移" onClick={() => void moveInList('platform', platformIds, p.id, -1)}>
                          ↑
                        </button>
                        <button type="button" className="icon-btn" title="下移" onClick={() => void moveInList('platform', platformIds, p.id, 1)}>
                          ↓
                        </button>
                        <button type="button" className="icon-btn" title="删除平台" onClick={() => void deletePlatform(p)}>
                          删除
                        </button>
                      </span>
                    </div>

                    {expanded &&
                      p.subjects.map((s) => {
                        const chapters = chaptersOfSubject(s);
                        const key = subjectKey(p.id, s.id);
                        const collapsed = collapsedSubjects.has(key);
                        const addingHere =
                          addingChapterFor !== null && addingChapterFor.platformId === p.id && addingChapterFor.subjectId === s.id;
                        return (
                          <div key={s.id}>
                            <div className="tree-row tree-subject">
                              {chapters.length > 0 ? (
                                <button
                                  type="button"
                                  className="tree-toggle"
                                  onClick={() => toggleSubject(p.id, s.id)}
                                  aria-label={collapsed ? `展开科目 ${s.name}` : `收起科目 ${s.name}`}
                                  aria-expanded={!collapsed}
                                  title={collapsed ? '展开章节' : '收起章节'}
                                >
                                  {collapsed ? '▸' : '▾'}
                                </button>
                              ) : (
                                <span className="tree-toggle-placeholder" aria-hidden="true" />
                              )}
                              {editing?.kind === 'subject' && editing.id === s.id && editing.platformId === p.id ? (
                                editorInput
                              ) : (
                                <span
                                  className="tree-label"
                                  onClick={() => {
                                    if (chapters.length > 0) toggleSubject(p.id, s.id);
                                  }}
                                  onDoubleClick={() => setEditing({ kind: 'subject', id: s.id, platformId: p.id, value: s.name })}
                                  title={chapters.length > 0 ? '单击收起/展开章节，双击重命名科目' : '双击重命名科目'}
                                >
                                  {s.name}
                                </span>
                              )}
                              <span className="tree-count">{chapters.length > 0 ? `${chapters.length} 章` : ''}</span>
                              <span className="row-actions">
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title="重命名科目"
                                  onClick={() => setEditing({ kind: 'subject', id: s.id, platformId: p.id, value: s.name })}
                                >
                                  改名
                                </button>
                                <button type="button" className="icon-btn" title="科目上移" onClick={() => void moveInList('subject', subjectIds, s.id, -1)}>
                                  ↑
                                </button>
                                <button type="button" className="icon-btn" title="科目下移" onClick={() => void moveInList('subject', subjectIds, s.id, 1)}>
                                  ↓
                                </button>
                                <button type="button" className="icon-btn" title="删除科目" onClick={() => void deleteSubject(s)}>
                                  删除
                                </button>
                              </span>
                              <button
                                type="button"
                                className="icon-btn add-chapter-btn"
                                title="在此科目下新建章节"
                                aria-label={`在 ${p.name} / ${s.name} 下新建章节`}
                                onClick={() => openAddChapter(p.id, s.id)}
                              >
                                ＋章节
                              </button>
                            </div>

                            {addingHere && (
                              <div className="tree-add-wrap subj">
                                <div className="tree-add-material">
                                  <input
                                    className="input input-sm"
                                    placeholder="章节名，如 第一章 总论"
                                    title="章节名，如 第一章 总论"
                                    value={newChapterTitle}
                                    autoFocus
                                    onChange={(e) => setNewChapterTitle(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') void commitAddChapter(p.id, s.id);
                                      if (e.key === 'Escape') setAddingChapterFor(null);
                                    }}
                                    aria-label="新章节名称"
                                  />
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    disabled={newChapterTitleTrimmed.length === 0}
                                    title={newChapterTitleTrimmed.length === 0 ? '请先输入章节名' : '创建章节'}
                                    onClick={() => void commitAddChapter(p.id, s.id)}
                                  >
                                    建
                                  </button>
                                </div>
                                <div className="tree-add-hint" role="status" aria-live="polite">
                                  {newChapterTitleTrimmed ? (
                                    <>
                                      将新建章节：
                                      <strong>
                                        {p.name} / {s.name} / {newChapterTitleTrimmed}
                                      </strong>
                                      ，按 Enter 或点「建」创建
                                    </>
                                  ) : (
                                    '输入章节名后按 Enter 或点「建」创建；创建后在右侧上传该章题目与答案 PDF'
                                  )}
                                </div>
                              </div>
                            )}

                            {!collapsed &&
                              chapters.map(({ chapter: ch, material: m }) => (
                                <div key={ch.id} className={`tree-row tree-chapter ${chapterId === ch.id ? 'selected' : ''}`}>
                                  {editing?.kind === 'chapter' && editing.id === ch.id ? (
                                    editorInput
                                  ) : (
                                    <span
                                      className="tree-label grow"
                                      onClick={() => {
                                        setChapterId(ch.id);
                                        setMaterialId(m.id);
                                      }}
                                      onDoubleClick={() => setEditing({ kind: 'chapter', id: ch.id, value: ch.title })}
                                      title={`p.${ch.pageStart}-${ch.pageEnd} · 题目 ${ch.questionCount}（已确认 ${ch.confirmedCount}）`}
                                    >
                                      {ch.title}
                                    </span>
                                  )}
                                  <span className="tree-count" title={`已确认 ${ch.confirmedCount} / 共 ${ch.questionCount}`}>
                                    {ch.questionCount > 0 ? `${ch.confirmedCount}/${ch.questionCount}` : `p.${ch.pageStart}-${ch.pageEnd}`}
                                  </span>
                                  {chapterId === ch.id && (
                                    <span className="row-actions">
                                      <button type="button" className="icon-btn" title="去改题（编辑答案与解析）" onClick={() => setView('editor')}>
                                        改题
                                      </button>
                                      <button type="button" className="icon-btn" title="去刷这一章" onClick={() => setView('practice')}>
                                        刷题
                                      </button>
                                      <button
                                        type="button"
                                        className="icon-btn"
                                        title="删除章节"
                                        onClick={() => void deleteChapter(ch.id, ch.title, m.id, m.chapters.length)}
                                      >
                                        删章
                                      </button>
                                    </span>
                                  )}
                                </div>
                              ))}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </div>
          )}

        </div>

        <div>
          <UploadPanel />
        </div>
      </div>
    </div>
  );
}
