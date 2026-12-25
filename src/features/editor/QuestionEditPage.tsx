import { useCallback, useEffect, useMemo, useState } from 'react';
import { findChapterInTree, useApp } from '../../app/AppContext';
import Modal from '../../components/Modal';
import PdfViewer from '../../components/pdf/PdfViewer';
import { call, errorMessage } from '../../shared/api';
import { isChoiceKind, isObjectiveKind, isSubjectiveKind, isTrueFalseKind, type QuestionDto, type SourceRef } from '../../shared/contracts/domain';
import { KIND_BADGES, KIND_LABELS, TRUE_FALSE_OPTIONS, formatAnswerKeys, formatDateTime } from '../../shared/format';

function previewText(s: string, len = 46): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > len ? `${t.slice(0, len)}…` : t;
}

function sortKeys(keys: string[]): string[] {
  return [...new Set(keys.map((k) => k.trim().toUpperCase()).filter(Boolean))].sort();
}

interface EditChapterOption {
  id: string;
  materialId: string;
  title: string;
  questionCount: number;
}

interface EditSubjectScope {
  id: string;
  name: string;
  chapters: EditChapterOption[];
}

interface EditPlatformScope {
  id: string;
  name: string;
  subjects: EditSubjectScope[];
}

interface EditDisciplineScope {
  id: string;
  name: string;
  platforms: EditPlatformScope[];
}

export default function QuestionEditPage() {
  const { tree, chapterId, setChapterId, setMaterialId, toast } = useApp();
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [draftKeys, setDraftKeys] = useState<string[]>([]);
  const [draftExplanation, setDraftExplanation] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pdfModal, setPdfModal] = useState<{ sourceId: string; page: number; title: string } | null>(null);
  // 级联选择：学科 → 平台 → 科目 → 章节（只保留有章节的分支）
  const [selDisc, setSelDisc] = useState<string | null>(null);
  const [selPlat, setSelPlat] = useState<string | null>(null);
  const [selSub, setSelSub] = useState<string | null>(null);
  const [selChapter, setSelChapter] = useState<string | null>(chapterId);

  const scope = useMemo<EditDisciplineScope[]>(() => {
    const out: EditDisciplineScope[] = [];
    for (const d of tree?.disciplines ?? []) {
      const platforms: EditPlatformScope[] = [];
      for (const p of d.platforms) {
        const subjects: EditSubjectScope[] = [];
        for (const s of p.subjects) {
          const chapters: EditChapterOption[] = s.materials.flatMap((m) =>
            m.chapters.map((c) => ({ id: c.id, materialId: c.materialId, title: c.title, questionCount: c.questionCount })),
          );
          if (chapters.length > 0) subjects.push({ id: s.id, name: s.name, chapters });
        }
        if (subjects.length > 0) platforms.push({ id: p.id, name: p.name, subjects });
      }
      if (platforms.length > 0) out.push({ id: d.id, name: d.name, platforms });
    }
    return out;
  }, [tree]);

  const chapterOptions = useMemo(
    () =>
      scope.flatMap((d) =>
        d.platforms.flatMap((p) => p.subjects.flatMap((s) => s.chapters.map((c) => ({ ...c, subjectName: s.name })))),
      ),
    [scope],
  );

  const discList = scope;
  const platList = selDisc ? (scope.find((d) => d.id === selDisc)?.platforms ?? []) : [];
  const subjList = selPlat ? (platList.find((p) => p.id === selPlat)?.subjects ?? []) : [];
  const chapList = selSub ? (subjList.find((s) => s.id === selSub)?.chapters ?? []) : [];

  // 当前章节（从目录/其他入口变化）→ 同步四级下拉的选中位置
  useEffect(() => {
    setSelChapter(chapterId);
    const loc = findChapterInTree(tree, chapterId);
    if (!loc) return;
    setSelDisc(loc.discipline.id);
    setSelPlat(loc.platform.id);
    setSelSub(loc.subject.id);
  }, [tree, chapterId]);

  // 未选章节时默认选第一个有题目的章节
  useEffect(() => {
    if (chapterOptions.length === 0) return;
    if (chapterId && chapterOptions.some((c) => c.id === chapterId)) return;
    const first = chapterOptions.find((c) => c.questionCount > 0) ?? chapterOptions[0];
    setSelChapter(first.id);
    setChapterId(first.id);
    setMaterialId(first.materialId);
  }, [chapterOptions, chapterId, setChapterId, setMaterialId]);

  const loadQuestions = useCallback(
    async (cid: string, keepSelection = true) => {
      setLoading(true);
      try {
        const list = await call('search_questions', { query: { chapterId: cid, limit: 500 } });
        setQuestions(list);
        setSelectedId((prev) => {
          if (keepSelection && prev && list.some((q) => q.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
      } catch (e) {
        toast(errorMessage(e), 'error');
        setQuestions([]);
        setSelectedId(null);
      } finally {
        setLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    setKeyword('');
    setSelectedId(null);
    setDirty(false);
    if (chapterId) void loadQuestions(chapterId, false);
    else {
      setQuestions([]);
      setSelectedId(null);
    }
  }, [chapterId, loadQuestions]);

  const selected = useMemo(() => questions.find((q) => q.id === selectedId) ?? null, [questions, selectedId]);

  // 选中题目变化时重置草稿
  useEffect(() => {
    if (!selected) {
      setDraftKeys([]);
      setDraftExplanation('');
      setDirty(false);
      return;
    }
    setDraftKeys(sortKeys(selected.correctKeys));
    setDraftExplanation(selected.explanation ?? '');
    setDirty(false);
  }, [selectedId, selected?.revision]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return questions;
    return questions.filter((q) => q.displayNo.toLowerCase().includes(kw) || q.stem.toLowerCase().includes(kw));
  }, [questions, keyword]);

  /** 切换学科/平台/科目/章节前的未保存确认 */
  const canSwitchScope = () => !dirty || window.confirm('当前题目的修改还没保存，确定切换章节吗？');

  const applyChapterOption = (c: EditChapterOption | undefined) => {
    setSelChapter(c ? c.id : null);
    setChapterId(c ? c.id : null);
    setMaterialId(c ? c.materialId : null);
  };

  const firstChapterOf = (s: EditSubjectScope | undefined) => s?.chapters.find((c) => c.questionCount > 0) ?? s?.chapters[0];

  const onDiscChange = (id: string) => {
    if (!canSwitchScope()) return;
    const d = scope.find((x) => x.id === id);
    const p = d?.platforms[0];
    const s = p?.subjects[0];
    setSelDisc(id);
    setSelPlat(p?.id ?? null);
    setSelSub(s?.id ?? null);
    applyChapterOption(firstChapterOf(s));
  };

  const onPlatChange = (id: string) => {
    if (!canSwitchScope()) return;
    const p = platList.find((x) => x.id === id);
    const s = p?.subjects[0];
    setSelPlat(id);
    setSelSub(s?.id ?? null);
    applyChapterOption(firstChapterOf(s));
  };

  const onSubChange = (id: string) => {
    if (!canSwitchScope()) return;
    const s = subjList.find((x) => x.id === id);
    setSelSub(id);
    applyChapterOption(firstChapterOf(s));
  };

  const onChapterChange = (id: string) => {
    if (!canSwitchScope()) return;
    const c = chapList.find((x) => x.id === id);
    if (!c) return;
    setSelChapter(c.id);
    setChapterId(c.id);
    setMaterialId(c.materialId);
  };

  const switchQuestion = (id: string) => {
    if (id === selectedId) return;
    if (dirty && !window.confirm('当前题目的修改还没保存，确定切换吗？')) return;
    setSelectedId(id);
  };

  const toggleKey = (key: string) => {
    if (!selected) return;
    const k = key.toUpperCase();
    if (isTrueFalseKind(selected.kind)) {
      setDraftKeys([k]);
      setDirty(true);
      return;
    }
    if (!isChoiceKind(selected.kind)) return;
    if (selected.kind === 'single_choice') {
      setDraftKeys([k]);
    } else {
      setDraftKeys((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
    }
    setDirty(true);
  };

  const validateDraft = (): string | null => {
    if (!selected) return '请先选择题';
    if (isChoiceKind(selected.kind)) {
      const keys = sortKeys(draftKeys);
      const optionKeys = selected.options.map((o) => o.key.toUpperCase());
      if (keys.length === 0) return '请至少选择 1 个正确答案';
      if (keys.some((k) => !optionKeys.includes(k))) return '答案不在该题选项中';
      if (selected.kind === 'single_choice' && keys.length !== 1) return '单选题只能有 1 个正确答案';
      if (selected.kind === 'multiple_choice' && keys.length < 2) return '多选题至少需要 2 个正确答案';
    } else if (isTrueFalseKind(selected.kind)) {
      const keys = sortKeys(draftKeys);
      if (keys.length !== 1 || !['T', 'F'].includes(keys[0])) return '判断题请选择「正确」或「错误」';
    } else if (isSubjectiveKind(selected.kind)) {
      if (!draftExplanation.trim()) return '参考答案 / 解析不能为空';
      if (draftKeys.length > 0) return '主观题不需要选项答案';
    } else {
      return '该题类型不支持编辑答案';
    }
    return null;
  };

  const save = async () => {
    if (!selected || saving) return;
    const err = validateDraft();
    if (err) {
      toast(err, 'error');
      return;
    }
    setSaving(true);
    try {
      const explanation = draftExplanation.trim() === '' ? null : draftExplanation.trim();
      const updated = await call('update_question_answer', {
        questionId: selected.id,
        correctKeys: isObjectiveKind(selected.kind) ? sortKeys(draftKeys) : [],
        explanation,
      });
      setQuestions((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
      setDraftKeys(sortKeys(updated.correctKeys));
      setDraftExplanation(updated.explanation ?? '');
      setDirty(false);
      toast(
        isObjectiveKind(updated.kind)
          ? `已保存题 ${updated.displayNo} 的答案与解析`
          : `已保存题 ${updated.displayNo} 的参考答案与解析`,
        'success',
      );
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const resetDraft = () => {
    if (!selected) return;
    setDraftKeys(sortKeys(selected.correctKeys));
    setDraftExplanation(selected.explanation ?? '');
    setDirty(false);
  };

  const sourceByRole = (role: 'question' | 'answer'): SourceRef | null => {
    if (!selected) return null;
    return selected.sources.find((s) => s.role === role) ?? null;
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">改题</div>
          <div className="page-sub">选择章节与题目，修改「答案 / 参考答案」和「解析」。保存后立即生效，已确认题仍可直接刷题。</div>
        </div>
      </div>

      <div className="editor-layout">
        <div className="card editor-list-card">
          <div className="editor-scope-grid">
            <label className="field">
              <span className="field-label">一级 · 学科</span>
              <select
                className="select input-sm"
                value={selDisc ?? ''}
                onChange={(e) => onDiscChange(e.target.value)}
                aria-label="选择题学科"
                disabled={discList.length === 0}
              >
                {discList.length === 0 && <option value="">还没有章节</option>}
                {discList.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">二级 · 平台</span>
              <select
                className="select input-sm"
                value={selPlat ?? ''}
                onChange={(e) => onPlatChange(e.target.value)}
                aria-label="选择题平台"
                disabled={platList.length === 0}
              >
                {platList.length === 0 && <option value="">—</option>}
                {platList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">三级 · 科目</span>
              <select
                className="select input-sm"
                value={selSub ?? ''}
                onChange={(e) => onSubChange(e.target.value)}
                aria-label="选择题科目"
                disabled={subjList.length === 0}
              >
                {subjList.length === 0 && <option value="">—</option>}
                {subjList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}（{s.chapters.length} 章）
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">四级 · 章节</span>
              <select
                className="select input-sm"
                value={selChapter ?? ''}
                onChange={(e) => onChapterChange(e.target.value)}
                aria-label="选择题章节"
                disabled={chapList.length === 0}
              >
                {chapList.length === 0 && <option value="">还没有章节</option>}
                {chapList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}（{c.questionCount} 题）
                  </option>
                ))}
              </select>
            </label>
          </div>

          <input
            className="input input-sm mb-8"
            placeholder="按题号或题干搜索，如 5.11 / 存货"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            aria-label="搜索题目"
          />

          <div className="small muted mb-8">
            {loading ? '加载中…' : `共 ${questions.length} 题${keyword.trim() ? `，筛选出 ${filtered.length} 题` : ''}`}
          </div>

          <div className="editor-qlist" role="listbox" aria-label="题目列表">
            {!loading && filtered.length === 0 && (
              <div className="small muted" style={{ padding: 8 }}>
                {questions.length === 0 ? '本章还没有题目：请先在题库页上传题目与答案文件（PDF / Word），让助手解析入库。' : '没有匹配的题目，换个关键词试试。'}
              </div>
            )}
            {filtered.map((q) => (
              <button
                key={q.id}
                type="button"
                role="option"
                aria-selected={q.id === selectedId}
                className={`editor-qitem ${q.id === selectedId ? 'selected' : ''}`}
                onClick={() => switchQuestion(q.id)}
              >
                <div className="row row-wrap" style={{ gap: 6 }}>
                  <strong className="editor-qno">{q.displayNo}</strong>
                  <span className={`badge ${KIND_BADGES[q.kind]}`}>{KIND_LABELS[q.kind]}</span>
                </div>
                <div className="editor-qpreview">{previewText(q.stem)}</div>
              </button>
            ))}
          </div>
        </div>

        <div>
          {!selected && (
            <div className="card">
              <div className="empty">
                <div className="empty-title">从左侧选择一道题</div>
                <div>选好题目后，可以在这里修改正确答案（单选 / 多选 / 判断）或参考答案（计算分析题 / 综合题 / 简答题）以及解析。</div>
              </div>
            </div>
          )}

          {selected && (
            <div className="card editor-detail">
              <div className="row row-wrap mb-12">
                <span className="chip">题 {selected.displayNo}</span>
                <span className={`badge ${KIND_BADGES[selected.kind]}`}>{KIND_LABELS[selected.kind]}</span>
                <span className="small muted">最近更新 {formatDateTime(selected.updatedAt)} · 修订 {selected.revision}</span>
                <div className="spacer" />
                {sourceByRole('question') && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const s = sourceByRole('question')!;
                      setPdfModal({ sourceId: s.sourceId, page: s.pageStart, title: `题目原页 · 题 ${selected.displayNo}` });
                    }}
                  >
                    看题目原页
                  </button>
                )}
                {sourceByRole('answer') && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const s = sourceByRole('answer')!;
                      setPdfModal({ sourceId: s.sourceId, page: s.pageStart, title: `答案原页 · 题 ${selected.displayNo}` });
                    }}
                  >
                    看答案原页
                  </button>
                )}
              </div>

              <div className="small muted mb-8">题干（只读）</div>
              <div className="editor-stem">{selected.stem}</div>

              {(isChoiceKind(selected.kind) || isTrueFalseKind(selected.kind)) && (
                <>
                  {isChoiceKind(selected.kind) && (
                    <>
                      <div className="small muted mt-12 mb-8">选项（只读）</div>
                      <div className="editor-options">
                        {selected.options.map((o) => (
                          <div key={o.key} className={`editor-option ${draftKeys.includes(o.key.toUpperCase()) ? 'is-answer' : ''}`}>
                            <span className="option-letter">{o.key}</span>
                            <span className="grow" style={{ whiteSpace: 'pre-wrap' }}>
                              {o.text}
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  <div className="editor-answer-title mt-12">
                    正确答案
                    <span className="small muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                      {selected.kind === 'single_choice'
                        ? '单选题：点选 1 个正确选项'
                        : selected.kind === 'true_false'
                          ? '判断题：点选「正确」或「错误」'
                          : '多选题：点选 2 个及以上正确选项'}
                    </span>
                  </div>
                  <div className="row row-wrap">
                    {(isTrueFalseKind(selected.kind) ? TRUE_FALSE_OPTIONS : selected.options).map((o) => {
                      const active = draftKeys.includes(o.key.toUpperCase());
                      return (
                        <button
                          key={o.key}
                          type="button"
                          className={`btn editor-key-btn ${active ? 'active' : ''}`}
                          aria-pressed={active}
                          onClick={() => toggleKey(o.key)}
                        >
                          {isTrueFalseKind(selected.kind) ? o.text : o.key}
                        </button>
                      );
                    })}
                    <span className="small muted" style={{ alignSelf: 'center', marginLeft: 4 }}>
                      当前答案：{draftKeys.length > 0 ? formatAnswerKeys(selected.kind, sortKeys(draftKeys)) : '未选择'}
                    </span>
                  </div>

                  <label className="field mt-12">
                    <span className="field-label">解析（可修改，可留空）</span>
                    <textarea
                      className="textarea"
                      rows={8}
                      value={draftExplanation}
                      onChange={(e) => {
                        setDraftExplanation(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="输入题目解析…"
                      aria-label="题目解析"
                    />
                  </label>
                </>
              )}

              {isSubjectiveKind(selected.kind) && (
                <>
                  <div className="banner banner-info mt-12 upload-hint">
                    {KIND_LABELS[selected.kind]}没有选项答案，刷题时由你对照参考答案自评「做对了 / 做错了」。下方文本即参考答案与解析。
                  </div>
                  <label className="field mt-12">
                    <span className="field-label">参考答案 / 解析（可修改，不能为空）</span>
                    <textarea
                      className="textarea"
                      rows={16}
                      value={draftExplanation}
                      onChange={(e) => {
                        setDraftExplanation(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="输入参考答案与解析…"
                      aria-label="参考答案与解析"
                    />
                  </label>
                </>
              )}

              <div className="row row-wrap mt-16">
                <button type="button" className="btn btn-primary btn-lg" onClick={() => void save()} disabled={!dirty || saving}>
                  {saving ? '保存中…' : '保存答案与解析'}
                </button>
                <button type="button" className="btn" onClick={resetDraft} disabled={!dirty || saving}>
                  还原
                </button>
                <span className="small muted" style={{ alignSelf: 'center' }}>
                  {dirty ? '有未保存的修改' : '已是最新'}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {pdfModal && (
        <Modal title={pdfModal.title} onClose={() => setPdfModal(null)} wide>
          <div style={{ height: '72vh' }}>
            <PdfViewer sourceId={pdfModal.sourceId} page={pdfModal.page} height="100%" />
          </div>
        </Modal>
      )}
    </div>
  );
}
