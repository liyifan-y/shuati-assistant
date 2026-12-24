import { useEffect, useState } from 'react';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { MaterialNode, PlatformNode, SubjectNode } from '../../shared/contracts/domain';
import ImportPanel from '../import/ImportPanel';

type EditState = { kind: 'platform' | 'subject' | 'material' | 'chapter'; id: string; value: string } | null;

export default function CatalogPage() {
  const app = useApp();
  const { tree, reloadTree, toast, materialId, setMaterialId, chapterId, setChapterId, setView } = app;
  const [expandedPlatforms, setExpandedPlatforms] = useState<Set<string>>(new Set());
  const [expandedMaterials, setExpandedMaterials] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<EditState>(null);
  const [adding, setAdding] = useState<'platform' | 'subject' | null>(null);
  const [addingName, setAddingName] = useState('');
  const [addingMaterialFor, setAddingMaterialFor] = useState<string | null>(null);
  const [newMaterialSubject, setNewMaterialSubject] = useState('');
  const [newMaterialName, setNewMaterialName] = useState('');
  const [manageOpen, setManageOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 首次加载时默认展开有资料的平台
  useEffect(() => {
    if (!tree) return;
    setExpandedPlatforms((prev) => {
      if (prev.size > 0) return prev;
      const next = new Set(prev);
      for (const p of tree.platforms) {
        if (p.subjects.some((s) => s.materials.length > 0)) next.add(p.id);
      }
      return next;
    });
  }, [tree]);

  useEffect(() => {
    if (materialId) setExpandedMaterials((prev) => new Set(prev).add(materialId));
  }, [materialId]);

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

  const toggleMaterial = (id: string) => {
    setExpandedMaterials((prev) => {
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
      else if (kind === 'material') await call('rename_material', { id, name: value });
      else await call('rename_chapter', { id, title: value });
    });
    if (ok) setEditing(null);
  };

  const commitAdd = async () => {
    if (!adding) return;
    const name = addingName.trim();
    if (!name) {
      setAdding(null);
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

  const commitAddMaterial = async (platformId: string) => {
    const subjectId = newMaterialSubject || allSubjects[0]?.id || '';
    const name = newMaterialName.trim();
    if (!subjectId) {
      toast('请先选择科目', 'error');
      return;
    }
    if (!name) {
      toast('请先填写资料名称', 'error');
      return;
    }
    const ok = await run(async () => {
      const m = await call('create_material', { platformId, subjectId, name });
      setMaterialId(m.id);
    }, '资料已创建');
    if (ok) {
      setAddingMaterialFor(null);
      setNewMaterialName('');
      setExpandedPlatforms((prev) => new Set(prev).add(platformId));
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
    if (!window.confirm(`删除平台「${p.name}」？（仅当平台下没有资料时可删除）`)) return;
    await run(() => call('delete_platform', { id: p.id }));
  };
  const deleteSubject = async (s: SubjectNode) => {
    if (!window.confirm(`删除科目「${s.name}」？（仅当科目下没有资料时可删除）`)) return;
    await run(() => call('delete_subject', { id: s.id }));
  };
  const deleteMaterial = async (m: MaterialNode) => {
    if (!window.confirm(`删除资料「${m.name}」？其下的 PDF 关联、章节、题目、作答记录都会被删除，且不可恢复。`)) return;
    const ok = await run(() => call('delete_material', { id: m.id }), '资料已删除');
    if (ok && materialId === m.id) setMaterialId(null);
  };
  const deleteChapter = async (id: string, title: string) => {
    if (!window.confirm(`删除章节「${title}」？该章节下的题目与解析任务将一并删除。`)) return;
    const ok = await run(() => call('delete_chapter', { id }), '章节已删除');
    if (ok && chapterId === id) setChapterId(null);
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
  const materialCount = tree ? tree.platforms.reduce((n, p) => n + p.subjects.reduce((k, s) => k + s.materials.length, 0), 0) : 0;
  const newMaterialNameTrimmed = newMaterialName.trim();
  const newMaterialSubjectName =
    (allSubjects.find((s) => s.id === (newMaterialSubject || allSubjects[0]?.id)) ?? allSubjects[0])?.name ?? '';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">题库</div>
          <div className="page-sub">平台 → 科目 → 资料 → 章节。导入题目册/答案册 PDF，预检并切章后即可进入 AI 解析。</div>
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
            <span className="small muted">{tree ? `${materialCount} 本资料` : ''}</span>
          </div>
          {!tree && <div className="small muted">加载中…</div>}
          {tree && (
            <div className="tree" role="tree" aria-label="题库目录">
              {tree.platforms.map((p) => {
                const expanded = expandedPlatforms.has(p.id);
                const subjectsWithMat = p.subjects.filter((s) => s.materials.length > 0);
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
                      <span className="tree-count">{subjectsWithMat.reduce((n, s) => n + s.materials.length, 0) || ''}</span>
                      <span className="row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title="在此平台下新建资料"
                          onClick={() => {
                            setAddingMaterialFor(addingMaterialFor === p.id ? null : p.id);
                            setNewMaterialSubject(allSubjects[0]?.id ?? '');
                            setNewMaterialName('');
                            setExpandedPlatforms((prev) => new Set(prev).add(p.id));
                          }}
                        >
                          ＋资料
                        </button>
                        <button type="button" className="icon-btn" title="重命名" onClick={() => setEditing({ kind: 'platform', id: p.id, value: p.name })}>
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

                    {expanded && addingMaterialFor === p.id && (
                      <div className="tree-add-wrap">
                        <div className="tree-add-material">
                          <select
                            className="select input-sm"
                            value={newMaterialSubject || allSubjects[0]?.id || ''}
                            onChange={(e) => setNewMaterialSubject(e.target.value)}
                            aria-label="科目"
                            title="选择科目"
                          >
                            {allSubjects.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                          <input
                            className="input input-sm"
                            placeholder="资料名"
                            title="资料名，如 打好基础"
                            value={newMaterialName}
                            autoFocus
                            onChange={(e) => setNewMaterialName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitAddMaterial(p.id);
                              if (e.key === 'Escape') setAddingMaterialFor(null);
                            }}
                            aria-label="新资料名称"
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={newMaterialNameTrimmed.length === 0}
                            title={newMaterialNameTrimmed.length === 0 ? '请先输入资料名' : '创建资料'}
                            onClick={() => void commitAddMaterial(p.id)}
                          >
                            建
                          </button>
                        </div>
                        <div className="tree-add-hint" role="status" aria-live="polite">
                          {newMaterialNameTrimmed ? (
                            <>
                              将新建资料：
                              <strong>
                                {p.name} / {newMaterialSubjectName} / {newMaterialNameTrimmed}
                              </strong>
                              ，按 Enter 或点「建」确认
                            </>
                          ) : (
                            '输入资料名后按 Enter 或点「建」创建'
                          )}
                        </div>
                      </div>
                    )}

                    {expanded &&
                      subjectsWithMat.map((s) => (
                        <div key={s.id}>
                          <div className="tree-row tree-subject">
                            {editing?.kind === 'subject' && editing.id === s.id ? (
                              editorInput
                            ) : (
                              <span className="tree-label" onDoubleClick={() => setEditing({ kind: 'subject', id: s.id, value: s.name })} title="双击重命名">
                                {s.name}
                              </span>
                            )}
                            <span className="tree-count">{s.materials.length}</span>
                          </div>
                          {s.materials.map((m) => {
                            const mExpanded = expandedMaterials.has(m.id);
                            return (
                              <div key={m.id}>
                                <div className={`tree-row tree-material ${materialId === m.id ? 'selected' : ''}`}>
                                  <button
                                    type="button"
                                    className="tree-toggle"
                                    onClick={() => toggleMaterial(m.id)}
                                    aria-label={mExpanded ? '折叠章节' : '展开章节'}
                                  >
                                    {mExpanded ? '▾' : '▸'}
                                  </button>
                                  {editing?.kind === 'material' && editing.id === m.id ? (
                                    editorInput
                                  ) : (
                                    <span
                                      className="tree-label"
                                      onClick={() => {
                                        setMaterialId(m.id);
                                        setExpandedMaterials((prev) => new Set(prev).add(m.id));
                                      }}
                                      title="点击查看资料详情"
                                    >
                                      {m.name}
                                    </span>
                                  )}
                                  <span className="tree-count">
                                    {m.chapters.length > 0 ? `${m.chapters.length} 章` : m.sources.length > 0 ? `${m.sources.length} 文件` : ''}
                                  </span>
                                  <span className="row-actions">
                                    <button type="button" className="icon-btn" title="重命名" onClick={() => setEditing({ kind: 'material', id: m.id, value: m.name })}>
                                      改名
                                    </button>
                                    <button type="button" className="icon-btn" title="删除资料" onClick={() => void deleteMaterial(m)}>
                                      删除
                                    </button>
                                  </span>
                                </div>
                                {mExpanded &&
                                  m.chapters.map((ch) => (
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
                                            onClick={() => void deleteChapter(ch.id, ch.title)}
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
                      ))}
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
              <div className="small muted mb-8 mt-12">科目（全部）</div>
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
