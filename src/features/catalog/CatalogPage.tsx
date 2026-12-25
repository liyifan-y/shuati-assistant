import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { findSubjectInTree, useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { DisciplineNode, PlatformNode, SubjectNode } from '../../shared/contracts/domain';
import UploadPanel from '../import/UploadPanel';

type EditState = { kind: 'discipline' | 'platform' | 'subject' | 'chapter'; id: string; value: string } | null;

/** 正在内联新建的子项：父级 id 一并记录，避免同名/多层级时定位错位 */
type AddingTarget =
  | { kind: 'platform'; disciplineId: string }
  | { kind: 'subject'; disciplineId: string; platformId: string }
  | { kind: 'chapter'; disciplineId: string; platformId: string; subjectId: string }
  | null;

/** 把某科目下的所有章节摊平：目录按 学科 → 平台 → 科目 → 章节 展示，资料层由程序内部维护、不在界面露出 */
function chaptersOfSubject(s: SubjectNode) {
  return s.materials.flatMap((m) => m.chapters.map((chapter) => ({ chapter, material: m })));
}

function hasChapters(p: PlatformNode): boolean {
  return p.subjects.some((s) => s.materials.some((m) => m.chapters.length > 0));
}

function disciplineChapterCount(d: DisciplineNode): number {
  return d.platforms.reduce((n, p) => n + p.subjects.reduce((k, s) => k + chaptersOfSubject(s).length, 0), 0);
}

function platformChapterCount(p: PlatformNode): number {
  return p.subjects.reduce((k, s) => k + chaptersOfSubject(s).length, 0);
}

function sameTarget(a: AddingTarget, b: AddingTarget): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'platform' && b.kind === 'platform') return a.disciplineId === b.disciplineId;
  if (a.kind === 'subject' && b.kind === 'subject') return a.disciplineId === b.disciplineId && a.platformId === b.platformId;
  if (a.kind === 'chapter' && b.kind === 'chapter') {
    return a.disciplineId === b.disciplineId && a.platformId === b.platformId && a.subjectId === b.subjectId;
  }
  return false;
}

export default function CatalogPage() {
  const app = useApp();
  const { tree, reloadTree, toast, subjectId, setSubjectId, materialId, setMaterialId, chapterId, setChapterId, setView, findChapter, catalogUi, saveCatalogUi } = app;
  const [expandedDisciplines, setExpandedDisciplines] = useState<Set<string>>(() => new Set(catalogUi.expandedDisciplines));
  const [expandedPlatforms, setExpandedPlatforms] = useState<Set<string>>(() => new Set(catalogUi.expandedPlatforms));
  const [collapsedSubjects, setCollapsedSubjects] = useState<Set<string>>(() => new Set(catalogUi.collapsedSubjects));
  const [uiInitialized, setUiInitialized] = useState(catalogUi.initialized);
  const [editing, setEditing] = useState<EditState>(null);
  const [adding, setAdding] = useState<AddingTarget>(null);
  const [addingName, setAddingName] = useState('');
  const [addingDiscipline, setAddingDiscipline] = useState(false);
  const [newDisciplineName, setNewDisciplineName] = useState('');
  const [busy, setBusy] = useState(false);

  // 整个应用会话只在首次拿到目录树时自动展开有章节的学科/平台；之后用户手动折叠（哪怕全部收起）不会被重新展开
  useEffect(() => {
    if (!tree || uiInitialized) return;
    setUiInitialized(true);
    setExpandedDisciplines(() => {
      const next = new Set<string>();
      for (const d of tree.disciplines) {
        if (d.platforms.some(hasChapters)) next.add(d.id);
      }
      return next;
    });
    setExpandedPlatforms(() => {
      const next = new Set<string>();
      for (const d of tree.disciplines) {
        for (const p of d.platforms) {
          if (hasChapters(p)) next.add(p.id);
        }
      }
      return next;
    });
  }, [tree, uiInitialized]);

  // 把展开/收起状态保存在 App 级：切到「改题 / 刷题 / 统计 / 设置」再切回「题库」仍保持用户离开时的折叠状态
  useEffect(() => {
    saveCatalogUi({ initialized: uiInitialized, expandedDisciplines, expandedPlatforms, collapsedSubjects });
  }, [uiInitialized, expandedDisciplines, expandedPlatforms, collapsedSubjects, saveCatalogUi]);

  // 当前生效的目标科目：选了章节就是章节所属科目，否则是单独选中的科目（右侧「目标科目」下拉或点击目录科目行）
  const activeSubjectId = findChapter(chapterId)?.subject.id ?? subjectId;

  // 在右侧上传面板切换目标科目时，把左侧目录对应学科/平台/科目展开，方便直接看到该科目的章节
  useEffect(() => {
    if (!subjectId || !tree) return;
    const loc = findSubjectInTree(tree, subjectId);
    if (!loc) return;
    setExpandedDisciplines((prev) => (prev.has(loc.discipline.id) ? prev : new Set(prev).add(loc.discipline.id)));
    setExpandedPlatforms((prev) => (prev.has(loc.platform.id) ? prev : new Set(prev).add(loc.platform.id)));
    setCollapsedSubjects((prev) => {
      if (!prev.has(subjectId)) return prev;
      const next = new Set(prev);
      next.delete(subjectId);
      return next;
    });
  }, [subjectId, tree]);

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

  const toggleInSet = (setter: Dispatch<SetStateAction<Set<string>>>, id: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandSubject = (subjectId: string) => {
    setCollapsedSubjects((prev) => {
      if (!prev.has(subjectId)) return prev;
      const next = new Set(prev);
      next.delete(subjectId);
      return next;
    });
  };

  /** 点击「＋平台 / ＋科目 / ＋章节」：只在该父级下展开新建表单（再次点击关闭），并确保父级处于展开状态 */
  const openAdd = (target: Exclude<AddingTarget, null>) => {
    if (sameTarget(adding, target)) {
      setAdding(null);
      return;
    }
    setAdding(target);
    setAddingName('');
    if (target.kind === 'platform') {
      setExpandedDisciplines((prev) => new Set(prev).add(target.disciplineId));
    } else if (target.kind === 'subject') {
      setExpandedDisciplines((prev) => new Set(prev).add(target.disciplineId));
      setExpandedPlatforms((prev) => new Set(prev).add(target.platformId));
    } else {
      setExpandedDisciplines((prev) => new Set(prev).add(target.disciplineId));
      setExpandedPlatforms((prev) => new Set(prev).add(target.platformId));
      expandSubject(target.subjectId);
    }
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
      if (kind === 'discipline') await call('rename_discipline', { id, name: value });
      else if (kind === 'platform') await call('rename_platform', { id, name: value });
      else if (kind === 'subject') await call('rename_subject', { id, name: value });
      else await call('rename_chapter', { id, title: value });
    });
    if (ok) setEditing(null);
  };

  const commitAddDiscipline = async () => {
    const name = newDisciplineName.trim();
    if (!name) {
      toast('请先填写学科名称', 'error');
      return;
    }
    const ok = await run(() => call('create_discipline', { name }), '学科已创建');
    if (ok) {
      setAddingDiscipline(false);
      setNewDisciplineName('');
    }
  };

  const commitAdd = async () => {
    if (!adding) return;
    const name = addingName.trim();
    if (!name) {
      toast('请先填写名称', 'error');
      return;
    }
    setBusy(true);
    try {
      if (adding.kind === 'platform') {
        await call('create_platform', { disciplineId: adding.disciplineId, name });
        setExpandedDisciplines((prev) => new Set(prev).add(adding.disciplineId));
        await reloadTree();
        toast('平台已创建', 'success');
      } else if (adding.kind === 'subject') {
        await call('create_subject', { platformId: adding.platformId, name });
        setExpandedDisciplines((prev) => new Set(prev).add(adding.disciplineId));
        setExpandedPlatforms((prev) => new Set(prev).add(adding.platformId));
        await reloadTree();
        toast('科目已创建', 'success');
      } else {
        const created = await call('create_chapter_entry', { platformId: adding.platformId, subjectId: adding.subjectId, title: name });
        setSubjectId(adding.subjectId);
        setChapterId(created.id);
        setMaterialId(created.materialId);
        setExpandedDisciplines((prev) => new Set(prev).add(adding.disciplineId));
        setExpandedPlatforms((prev) => new Set(prev).add(adding.platformId));
        expandSubject(adding.subjectId);
        await reloadTree();
        toast('章节已创建，请在右侧上传该章题目与答案文件', 'success');
      }
      setAdding(null);
      setAddingName('');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const moveInList = async (kind: 'discipline' | 'platform' | 'subject', ids: string[], id: string, dir: -1 | 1) => {
    const idx = ids.indexOf(id);
    const swap = idx + dir;
    if (idx < 0 || swap < 0 || swap >= ids.length) return;
    const next = [...ids];
    [next[idx], next[swap]] = [next[swap], next[idx]];
    await run(async () => {
      if (kind === 'discipline') await call('reorder_disciplines', { ids: next });
      else if (kind === 'platform') await call('reorder_platforms', { ids: next });
      else await call('reorder_subjects', { ids: next });
    });
  };

  const clearSelectionIf = (match: (loc: NonNullable<ReturnType<typeof findChapter>>) => boolean) => {
    const loc = findChapter(chapterId);
    if (loc && match(loc)) {
      setChapterId(null);
      setMaterialId(null);
    }
  };

  const deleteDiscipline = async (d: DisciplineNode) => {
    if (!window.confirm(`删除学科「${d.name}」？（仅当学科下没有任何平台时可删除，请先删除其下的平台与章节）`)) return;
    const ok = await run(() => call('delete_discipline', { id: d.id }), '学科已删除');
    if (ok) {
      clearSelectionIf((loc) => loc.discipline.id === d.id);
      if (findSubjectInTree(tree, subjectId)?.discipline.id === d.id) setSubjectId(null);
    }
  };
  const deletePlatform = async (p: PlatformNode) => {
    if (!window.confirm(`删除平台「${p.name}」？（仅当平台下没有任何章节时可删除；平台下的科目会一并删除）`)) return;
    const ok = await run(() => call('delete_platform', { id: p.id }), '平台已删除');
    if (ok) {
      clearSelectionIf((loc) => loc.platform.id === p.id);
      if (findSubjectInTree(tree, subjectId)?.platform.id === p.id) setSubjectId(null);
    }
  };
  const deleteSubject = async (s: SubjectNode) => {
    if (!window.confirm(`删除科目「${s.name}」？（仅当该科目下没有任何章节时可删除，请先删除该科目下的章节）`)) return;
    const ok = await run(() => call('delete_subject', { id: s.id }), '科目已删除');
    if (ok) {
      clearSelectionIf((loc) => loc.subject.id === s.id);
      if (subjectId === s.id) setSubjectId(null);
    }
  };
  const deleteChapter = async (chapterIdToDelete: string, title: string, belongsMaterialId: string, materialChapterCount: number) => {
    if (!window.confirm(`删除章节「${title}」？该章节的题目、作答记录、错题与上传记录将一并删除（已入库题目的 PDF 若只属于本章也会清理），且不可恢复。`)) return;
    const ok = await run(() => call('delete_chapter', { id: chapterIdToDelete }), '章节已删除');
    if (ok) {
      if (chapterId === chapterIdToDelete) setChapterId(null);
      if (materialId === belongsMaterialId && materialChapterCount <= 1) setMaterialId(null);
      setAdding(null);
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

  const addForm = (opts: {
    ariaLabel: string;
    placeholder: string;
    wrapClass: string;
    hintEmpty: string;
    hintPreview: ReactNode;
    onCancel: () => void;
  }) => {
    const trimmed = addingName.trim();
    return (
      <div className={`tree-add-wrap ${opts.wrapClass}`}>
        <div className="tree-add-material">
          <input
            className="input input-sm"
            placeholder={opts.placeholder}
            title={opts.placeholder}
            value={addingName}
            autoFocus
            onChange={(e) => setAddingName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitAdd();
              if (e.key === 'Escape') opts.onCancel();
            }}
            aria-label={opts.ariaLabel}
          />
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={trimmed.length === 0}
            title={trimmed.length === 0 ? '请先输入名称' : '创建'}
            onClick={() => void commitAdd()}
          >
            建
          </button>
        </div>
        <div className="tree-add-hint" role="status" aria-live="polite">
          {trimmed ? opts.hintPreview : opts.hintEmpty}
        </div>
      </div>
    );
  };

  const disciplineIds = tree?.disciplines.map((d) => d.id) ?? [];
  const totalChapters = tree ? tree.disciplines.reduce((n, d) => n + disciplineChapterCount(d), 0) : 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">题库</div>
          <div className="page-sub">
            学科 → 平台 → 科目 → 章节，适用于任意考试。左侧目录点科目或章节即可选中上传目标，也可在右侧按「目标科目 → 目标章节」两级选择；上传题目与答案文件（支持 PDF / Word）后由助手解析入库即可刷题。
          </div>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => {
              setAddingDiscipline(true);
              setNewDisciplineName('');
            }}
          >
            ＋ 学科
          </button>
        </div>
      </div>

      {addingDiscipline && (
        <div className="banner banner-info row">
          <span>新学科名称（如 注册会计师 / 中级会计职称）：</span>
          <input
            className="input input-sm"
            style={{ maxWidth: 260 }}
            autoFocus
            value={newDisciplineName}
            onChange={(e) => setNewDisciplineName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitAddDiscipline();
              if (e.key === 'Escape') setAddingDiscipline(false);
            }}
            aria-label="新学科名称"
          />
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void commitAddDiscipline()}>
            保存
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setAddingDiscipline(false)}>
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
                  还没有章节：按 学科 → 平台 → 科目 → 章节 逐级新建。例如先点右上角「＋ 学科」，再在学科行点「＋平台」、平台行点「＋科目」、科目行点「＋章节」。
                </div>
              )}
              {tree.disciplines.map((d) => {
                const dExpanded = expandedDisciplines.has(d.id);
                const dCount = disciplineChapterCount(d);
                const addingPlatformHere = adding !== null && adding.kind === 'platform' && adding.disciplineId === d.id;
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
                      {editing?.kind === 'discipline' && editing.id === d.id ? (
                        editorInput
                      ) : (
                        <span
                          className="tree-label"
                          onClick={() => toggleInSet(setExpandedDisciplines, d.id)}
                          onDoubleClick={() => setEditing({ kind: 'discipline', id: d.id, value: d.name })}
                          title="单击收起/展开，双击重命名学科"
                        >
                          {d.name}
                        </span>
                      )}
                      <span className="tree-count">{dCount > 0 ? `${dCount} 章` : ''}</span>
                      <span className="row-actions">
                        <button type="button" className="icon-btn" title="重命名学科" onClick={() => setEditing({ kind: 'discipline', id: d.id, value: d.name })}>
                          改名
                        </button>
                        <button type="button" className="icon-btn" title="学科上移" onClick={() => void moveInList('discipline', disciplineIds, d.id, -1)}>
                          ↑
                        </button>
                        <button type="button" className="icon-btn" title="学科下移" onClick={() => void moveInList('discipline', disciplineIds, d.id, 1)}>
                          ↓
                        </button>
                        <button type="button" className="icon-btn" title="删除学科" onClick={() => void deleteDiscipline(d)}>
                          删除
                        </button>
                      </span>
                      <button
                        type="button"
                        className="icon-btn add-child-btn"
                        title="在此学科下新建平台"
                        aria-label={`在 ${d.name} 下新建平台`}
                        onClick={() => openAdd({ kind: 'platform', disciplineId: d.id })}
                      >
                        ＋平台
                      </button>
                    </div>

                    {addingPlatformHere &&
                      addForm({
                        ariaLabel: '新平台名称',
                        placeholder: '平台名，如 斯尔',
                        wrapClass: 'lv-platform',
                        hintEmpty: '输入平台名后按 Enter 或点「建」创建；创建后可继续在平台下新建科目',
                        hintPreview: (
                          <>
                            将新建平台：
                            <strong>
                              {d.name} / {addingName.trim()}
                            </strong>
                            ，按 Enter 或点「建」创建
                          </>
                        ),
                        onCancel: () => setAdding(null),
                      })}

                    {dExpanded &&
                      d.platforms.map((p) => {
                        const pExpanded = expandedPlatforms.has(p.id);
                        const pCount = platformChapterCount(p);
                        const addingSubjectHere = adding !== null && adding.kind === 'subject' && adding.disciplineId === d.id && adding.platformId === p.id;
                        const platformIds = d.platforms.map((x) => x.id);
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
                              {editing?.kind === 'platform' && editing.id === p.id ? (
                                editorInput
                              ) : (
                                <span
                                  className="tree-label"
                                  onClick={() => toggleInSet(setExpandedPlatforms, p.id)}
                                  onDoubleClick={() => setEditing({ kind: 'platform', id: p.id, value: p.name })}
                                  title="单击收起/展开，双击重命名平台"
                                >
                                  {p.name}
                                </span>
                              )}
                              <span className="tree-count">{pCount > 0 ? `${pCount} 章` : ''}</span>
                              <span className="row-actions">
                                <button type="button" className="icon-btn" title="重命名平台" onClick={() => setEditing({ kind: 'platform', id: p.id, value: p.name })}>
                                  改名
                                </button>
                                <button type="button" className="icon-btn" title="平台上移" onClick={() => void moveInList('platform', platformIds, p.id, -1)}>
                                  ↑
                                </button>
                                <button type="button" className="icon-btn" title="平台下移" onClick={() => void moveInList('platform', platformIds, p.id, 1)}>
                                  ↓
                                </button>
                                <button type="button" className="icon-btn" title="删除平台" onClick={() => void deletePlatform(p)}>
                                  删除
                                </button>
                              </span>
                              <button
                                type="button"
                                className="icon-btn add-child-btn"
                                title="在此平台下新建科目"
                                aria-label={`在 ${p.name} 下新建科目`}
                                onClick={() => openAdd({ kind: 'subject', disciplineId: d.id, platformId: p.id })}
                              >
                                ＋科目
                              </button>
                            </div>

                            {addingSubjectHere &&
                              addForm({
                                ariaLabel: '新科目名称',
                                placeholder: '科目名，如 会计',
                                wrapClass: 'lv-subject',
                                hintEmpty: '输入科目名后按 Enter 或点「建」创建；该科目只属于当前平台',
                                hintPreview: (
                                  <>
                                    将新建科目：
                                    <strong>
                                      {d.name} / {p.name} / {addingName.trim()}
                                    </strong>
                                    ，按 Enter 或点「建」创建
                                  </>
                                ),
                                onCancel: () => setAdding(null),
                              })}

                            {pExpanded &&
                              p.subjects.map((s) => {
                                const chapters = chaptersOfSubject(s);
                                const collapsed = collapsedSubjects.has(s.id);
                                const isActiveSubject = activeSubjectId === s.id;
                                const addingChapterHere =
                                  adding !== null &&
                                  adding.kind === 'chapter' &&
                                  adding.disciplineId === d.id &&
                                  adding.platformId === p.id &&
                                  adding.subjectId === s.id;
                                const subjectIds = p.subjects.map((x) => x.id);
                                return (
                                  <div key={s.id}>
                                    <div className={`tree-row tree-subject ${isActiveSubject ? 'selected' : ''}`}>
                                      {chapters.length > 0 ? (
                                        <button
                                          type="button"
                                          className="tree-toggle"
                                          onClick={() => toggleInSet(setCollapsedSubjects, s.id)}
                                          aria-label={collapsed ? `展开科目 ${s.name}` : `收起科目 ${s.name}`}
                                          aria-expanded={!collapsed}
                                          title={collapsed ? '展开章节' : '收起章节'}
                                        >
                                          {collapsed ? '▸' : '▾'}
                                        </button>
                                      ) : (
                                        <span className="tree-toggle-placeholder" aria-hidden="true" />
                                      )}
                                      {editing?.kind === 'subject' && editing.id === s.id ? (
                                        editorInput
                                      ) : (
                                        <span
                                          className="tree-label"
                                          onClick={(e) => {
                                            if (e.detail > 1) return;
                                            if (!isActiveSubject) {
                                              // 选中该科目作为上传目标（右侧「目标科目」同步；章节留空，由下一级选择或整本上传）
                                              setSubjectId(s.id);
                                              setChapterId(null);
                                              setMaterialId(null);
                                              expandSubject(s.id);
                                            } else if (chapters.length > 0) {
                                              // 已选中该科目：再点一次收起/展开章节
                                              toggleInSet(setCollapsedSubjects, s.id);
                                            }
                                          }}
                                          onDoubleClick={() => setEditing({ kind: 'subject', id: s.id, value: s.name })}
                                          title={
                                            isActiveSubject
                                              ? chapters.length > 0
                                                ? '已选中该科目：单击收起/展开章节，双击重命名科目'
                                                : '已选中该科目，双击重命名科目'
                                              : chapters.length > 0
                                                ? '单击选中该科目（再点收起/展开章节），双击重命名科目'
                                                : '单击选中该科目，双击重命名科目'
                                          }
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
                                          onClick={() => setEditing({ kind: 'subject', id: s.id, value: s.name })}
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
                                        onClick={() => openAdd({ kind: 'chapter', disciplineId: d.id, platformId: p.id, subjectId: s.id })}
                                      >
                                        ＋章节
                                      </button>
                                    </div>

                                    {addingChapterHere &&
                                      addForm({
                                        ariaLabel: '新章节名称',
                                        placeholder: '章节名，如 第一章 总论',
                                        wrapClass: 'subj',
                                        hintEmpty: '输入章节名后按 Enter 或点「建」创建；创建后在右侧上传该章题目与答案文件（PDF / Word）',
                                        hintPreview: (
                                          <>
                                            将新建章节：
                                            <strong>
                                              {d.name} / {p.name} / {s.name} / {addingName.trim()}
                                            </strong>
                                            ，按 Enter 或点「建」创建
                                          </>
                                        ),
                                        onCancel: () => setAdding(null),
                                      })}

                                    {!collapsed &&
                                      chapters.map(({ chapter: ch, material: m }) => (
                                        <div key={ch.id} className={`tree-row tree-chapter ${chapterId === ch.id ? 'selected' : ''}`}>
                                          {editing?.kind === 'chapter' && editing.id === ch.id ? (
                                            editorInput
                                          ) : (
                                            <span
                                              className="tree-label grow"
                                              onClick={() => {
                                                setSubjectId(s.id);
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
