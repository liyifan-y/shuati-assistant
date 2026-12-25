import { useEffect, useState } from 'react';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { PlatformNode, SubjectNode } from '../../shared/contracts/domain';
import ImportPanel from '../import/ImportPanel';

type EditState = { kind: 'platform' | 'subject' | 'chapter'; id: string; value: string } | null;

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
  const [editing, setEditing] = useState<EditState>(null);
  const [adding, setAdding] = useState<'platform' | 'subject' | null>(null);
  const [addingName, setAddingName] = useState('');
  const [addingChapterFor, setAddingChapterFor] = useState<string | null>(null);
  const [newChapterTitle, setNewChapterTitle] = useState('');
  const [manageOpen, setManageOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 首次加载时默认展开有章节的平台
  useEffect(() => {
    if (!tree) return;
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
      await reloadTree();
      toast('章节已创建，请在右侧导入该章 PDF', 'success');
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
    if (!window.confirm(`删除章节「${title}」？该章节的 PDF、解析任务、题目与作答记录将一并删除，且不可恢复。`)) return;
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
          <div className="page-sub">平台 → 科目 → 章节。在科目下新建章节，导入题目册 PDF 并预检后即可进入 AI 解析。</div>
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
                  还没有章节：点开平台，把鼠标移到科目上，点右侧「＋章节」新建，例如 斯尔 → 会计 → 第一章 总论。
                </div>
              )}
              {tree.platforms.map((p) => {
                const expanded = expandedPlatforms.has(p.id);
                const platformChapterCount = p.subjects.reduce((k, s) => k + chaptersOfSubject(s).length, 0);
                return (
                  <div key={p.id} className="tree-platform">
                    <div className="tree-row">
                      <button type="button" className="tree-toggle" onClick={() => togglePlatform(p.id)} aria-label={expanded ? '折叠' : '展开'}>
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
                        return (
                          <div key={s.id}>
                            <div className="tree-row tree-subject">
                              {editing?.kind === 'subject' && editing.id === s.id ? (
                                editorInput
                              ) : (
                                <span
                                  className="tree-label"
                                  onDoubleClick={() => setEditing({ kind: 'subject', id: s.id, value: s.name })}
                                  title="双击重命名科目"
                                >
                                  {s.name}
                                </span>
                              )}
                              <span className="tree-count">{chapters.length > 0 ? `${chapters.length} 章` : ''}</span>
                              <span className="row-actions">
                                <button type="button" className="icon-btn" title="重命名科目" onClick={() => setEditing({ kind: 'subject', id: s.id, value: s.name })}>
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
                                onClick={() => {
                                  setAddingChapterFor(addingChapterFor === s.id ? null : s.id);
                                  setNewChapterTitle('');
                                }}
                              >
                                ＋章节
                              </button>
                            </div>

                            {addingChapterFor === s.id && (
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
                                    '输入章节名后按 Enter 或点「建」创建；创建后在右侧导入该章 PDF'
                                  )}
                                </div>
                              </div>
                            )}

                            {chapters.map(({ chapter: ch, material: m }) => (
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
                                    <button type="button" className="icon-btn" title="去 AI 解析这一章" onClick={() => setView('parse')}>
                                      解析
                                    </button>
                                    <button type="button" className="icon-btn" title="去校对台" onClick={() => setView('review')}>
                                      校对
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

          <div className="divider" />
          <div className="collapse-head" onClick={() => setManageOpen((v) => !v)} role="button" tabIndex={0}>
            <span>管理平台与科目</span>
            <span className="small">{manageOpen ? '收起 ▴' : '展开 ▾'}</span>
          </div>
          {manageOpen && tree && (
            <div className="mt-8">
              <div className="small muted mb-8">平台（全部）</div>
              {tree.platforms.map((p) => (
                <div key={p.id} className="row" style={{ marginBottom: 4 }}>
                  <span className="grow tree-label">{p.name}</span>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing({ kind: 'platform', id: p.id, value: p.name })}>
                    改名
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void moveInList('platform', platformIds, p.id, -1)}>
                    ↑
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void moveInList('platform', platformIds, p.id, 1)}>
                    ↓
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void deletePlatform(p)}>
                    删除
                  </button>
                </div>
              ))}
              <div className="small muted mb-8 mt-12">科目（全部平台共用同一套科目）</div>
              {allSubjects.map((s) => (
                <div key={s.id} className="row" style={{ marginBottom: 4 }}>
                  <span className="grow tree-label">{s.name}</span>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing({ kind: 'subject', id: s.id, value: s.name })}>
                    改名
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void moveInList('subject', subjectIds, s.id, -1)}>
                    ↑
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void moveInList('subject', subjectIds, s.id, 1)}>
                    ↓
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => void deleteSubject(s)}>
                    删除
                  </button>
                </div>
              ))}
              {editing && (editing.kind === 'platform' || editing.kind === 'subject') && <div className="banner banner-info mt-8">{editorInput}</div>}
            </div>
          )}
        </div>

        <div>
          <ImportPanel />
        </div>
      </div>
    </div>
  );
}
