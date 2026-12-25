import { useCallback, useEffect, useMemo, useState } from 'react';
import { allMaterials, useApp } from '../../app/AppContext';
import Modal from '../../components/Modal';
import PdfViewer from '../../components/pdf/PdfViewer';
import { call, errorMessage } from '../../shared/api';
import { isChoiceKind, isSubjectiveKind, type QuestionDto, type SourceRef } from '../../shared/contracts/domain';
import { KIND_BADGES, KIND_LABELS, formatDateTime } from '../../shared/format';

function previewText(s: string, len = 46): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > len ? `${t.slice(0, len)}…` : t;
}

function sortKeys(keys: string[]): string[] {
  return [...new Set(keys.map((k) => k.trim().toUpperCase()).filter(Boolean))].sort();
}

export default function QuestionEditPage() {
  const { tree, chapterId, materialId, setChapterId, setMaterialId, toast } = useApp();
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [draftKeys, setDraftKeys] = useState<string[]>([]);
  const [draftExplanation, setDraftExplanation] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pdfModal, setPdfModal] = useState<{ sourceId: string; page: number; title: string } | null>(null);

  const chapterOptions = useMemo(() => {
    const out: { id: string; materialId: string; label: string; questionCount: number }[] = [];
    for (const { disciplineName, platformName, subjectName, material } of allMaterials(tree)) {
      for (const c of material.chapters) {
        out.push({
          id: c.id,
          materialId: c.materialId,
          label: `${disciplineName} / ${platformName} / ${subjectName} / ${c.title}（${c.questionCount} 题）`,
          questionCount: c.questionCount,
        });
      }
    }
    return out;
  }, [tree]);

  // 未选章节时默认选第一个有题目的章节
  useEffect(() => {
    if (chapterOptions.length === 0) return;
    if (chapterId && chapterOptions.some((c) => c.id === chapterId)) return;
    const first = chapterOptions.find((c) => c.questionCount > 0) ?? chapterOptions[0];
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

  const switchQuestion = (id: string) => {
    if (id === selectedId) return;
    if (dirty && !window.confirm('当前题目的修改还没保存，确定切换吗？')) return;
    setSelectedId(id);
  };

  const toggleKey = (key: string) => {
    if (!selected || !isChoiceKind(selected.kind)) return;
    const k = key.toUpperCase();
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
        correctKeys: isChoiceKind(selected.kind) ? sortKeys(draftKeys) : [],
        explanation,
      });
      setQuestions((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
      setDraftKeys(sortKeys(updated.correctKeys));
      setDraftExplanation(updated.explanation ?? '');
      setDirty(false);
      toast(
        isChoiceKind(updated.kind)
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
          <label className="field mb-12">
            <span className="field-label">章节</span>
            <select
              className="select input-sm"
              value={chapterId ?? ''}
              onChange={(e) => {
                const cid = e.target.value || null;
                const opt = chapterOptions.find((c) => c.id === cid);
                if (dirty && !window.confirm('当前题目的修改还没保存，确定切换章节吗？')) return;
                setChapterId(cid);
                setMaterialId(cid && opt ? opt.materialId : cid ? materialId : null);
              }}
              aria-label="选择题章节"
            >
              {chapterOptions.length === 0 && <option value="">还没有章节</option>}
              {chapterOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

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
                {questions.length === 0 ? '本章还没有题目：请先在题库页上传题目与答案 PDF，让助手解析入库。' : '没有匹配的题目，换个关键词试试。'}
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
                <div>选好题目后，可以在这里修改正确答案（单选/多选）或参考答案（计算分析题/综合题）以及解析。</div>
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

                  <div className="editor-answer-title mt-12">
                    正确答案
                    <span className="small muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                      {selected.kind === 'single_choice' ? '单选题：点选 1 个正确选项' : '多选题：点选 2 个及以上正确选项'}
                    </span>
                  </div>
                  <div className="row row-wrap">
                    {selected.options.map((o) => {
                      const active = draftKeys.includes(o.key.toUpperCase());
                      return (
                        <button
                          key={o.key}
                          type="button"
                          className={`btn editor-key-btn ${active ? 'active' : ''}`}
                          aria-pressed={active}
                          onClick={() => toggleKey(o.key)}
                        >
                          {o.key}
                        </button>
                      );
                    })}
                    <span className="small muted" style={{ alignSelf: 'center', marginLeft: 4 }}>
                      当前答案：{draftKeys.length > 0 ? sortKeys(draftKeys).join('、') : '未选择'}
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
                    {selected.kind === 'calculation' ? '计算分析题' : '综合题'}没有选项答案，刷题时由你对照参考答案自评「做对了 / 做错了」。下方文本即参考答案与解析。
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
