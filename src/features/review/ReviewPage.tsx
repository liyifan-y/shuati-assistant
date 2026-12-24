import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../app/AppContext';
import PdfViewer from '../../components/pdf/PdfViewer';
import { call, errorMessage } from '../../shared/api';
import type {
  PairingReport,
  QuestionCandidateDto,
  QuestionDto,
  QuestionKind,
  QuestionOption,
  QuestionVersionDto,
  ReviewFilter,
  ReviewStatus,
  SourceDocumentDto,
  SourceRole,
  WarningCode,
} from '../../shared/contracts/domain';
import { KIND_LABELS, ROLE_LABELS, STATUS_LABELS, formatDateTime, warningLabel } from '../../shared/format';

interface FormState {
  displayNo: string;
  kind: QuestionKind;
  stem: string;
  options: QuestionOption[];
  correctKeys: string[];
  explanation: string;
}

function formFrom(q: QuestionDto): FormState {
  return {
    displayNo: q.displayNo,
    kind: q.kind,
    stem: q.stem,
    options: q.options.map((o, i) => ({ ...o, sortIndex: i })),
    correctKeys: [...q.correctKeys],
    explanation: q.explanation ?? '',
  };
}

const STATUS_BADGE: Record<ReviewStatus, string> = { pending: 'badge-amber', confirmed: 'badge-green', flagged: 'badge-red' };

const FILTERS: { key: ReviewFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'warnings', label: '含疑点' },
  { key: 'pending', label: '待校对' },
  { key: 'flagged', label: '标疑' },
  { key: 'confirmed', label: '已确认' },
];

export default function ReviewPage() {
  const { chapterId, findChapter, tree, reloadTree, toast, setView } = useApp();
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [warningsFirst, setWarningsFirst] = useState(true);
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [mergeMode, setMergeMode] = useState(false);
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [pairReport, setPairReport] = useState<PairingReport | null>(null);
  const [candidates, setCandidates] = useState<QuestionCandidateDto[]>([]);
  const [versions, setVersions] = useState<QuestionVersionDto[]>([]);
  const [pdfRole, setPdfRole] = useState<'question' | 'answer'>('question');
  const [pdfPage, setPdfPage] = useState(1);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualSourceId, setManualSourceId] = useState('');
  const [manualStart, setManualStart] = useState('1');
  const [manualEnd, setManualEnd] = useState('1');
  const [manualExcerpt, setManualExcerpt] = useState('');
  const [showVersions, setShowVersions] = useState(false);

  const found = findChapter(chapterId);
  const chapter = found?.chapter ?? null;
  const material = found?.material ?? null;
  const current = useMemo(() => questions.find((q) => q.id === selectedId) ?? null, [questions, selectedId]);
  const formRef = useRef<FormState | null>(null);
  formRef.current = form;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const questionSources = useMemo<SourceDocumentDto[]>(() => (material?.sources ?? []).filter((s) => s.role === 'question' || s.role === 'mixed'), [material]);
  const answerSources = useMemo<SourceDocumentDto[]>(() => (material?.sources ?? []).filter((s) => s.role === 'answer'), [material]);

  const sortedQuestions = useMemo(() => {
    if (!warningsFirst) return questions;
    const has = (q: QuestionDto) => q.warnings.length > 0;
    return [...questions].sort((a, b) => Number(has(b)) - Number(has(a)));
  }, [questions, warningsFirst]);

  const reloadList = useCallback(
    async (keepId?: string | null) => {
      if (!chapterId) return [];
      setLoading(true);
      try {
        const list = await call('list_review_questions', { chapterId, filter });
        setQuestions(list);
        const wantId = keepId !== undefined ? keepId : selectedId;
        if (wantId && list.some((q) => q.id === wantId)) setSelectedId(wantId);
        else setSelectedId(list[0]?.id ?? null);
        return list;
      } catch (e) {
        toast(errorMessage(e), 'error');
        return [];
      } finally {
        setLoading(false);
      }
    },
    [chapterId, filter, selectedId, toast],
  );

  // 章节/筛选变化 → 重新加载
  useEffect(() => {
    setMergeMode(false);
    setMergeIds([]);
    setPairReport(null);
    setSelectedId(null);
    setForm(null);
    setDirty(false);
    if (chapterId) void reloadList(null);
  }, [chapterId, filter]);

  // 选中题目变化 → 重置表单并加载候选/历史
  useEffect(() => {
    const q = questions.find((x) => x.id === selectedId) ?? null;
    if (!q) {
      setForm(null);
      setDirty(false);
      return;
    }
    // 有未保存编辑时不重置表单；否则同步为最新数据
    if (!dirtyRef.current) {
      setForm(formFrom(q));
      setDirty(false);
    }
    (async () => {
      try {
        const [cands, vers] = await Promise.all([call('list_question_candidates', { questionId: q.id }), call('list_question_versions', { questionId: q.id })]);
        setCandidates(cands);
        setVersions(vers);
      } catch {
        setCandidates([]);
        setVersions([]);
      }
    })();
  }, [selectedId, questions]);

  // 选中题目时：跳转 PDF 到对应来源页
  useEffect(() => {
    if (!current) return;
    const pref = pdfRole === 'answer' ? (answerSources.length > 0 ? 'answer' : 'question') : 'question';
    const src = current.sources.find((s) => (pref === 'answer' ? s.role === 'answer' : s.role !== 'answer'));
    if (src) setPdfPage(src.pageStart);
  }, [selectedId]);

  const activeSource: SourceDocumentDto | null = useMemo(() => {
    const q = current;
    if (q) {
      if (pdfRole === 'answer') {
        const ansSrc = q.sources.find((s) => s.role === 'answer');
        const byId = ansSrc ? answerSources.find((s) => s.id === ansSrc.sourceId) : undefined;
        if (byId) return byId;
        if (answerSources[0]) return answerSources[0];
      }
      const qSrc = q.sources.find((s) => s.role !== 'answer');
      const byId = qSrc ? questionSources.find((s) => s.id === qSrc.sourceId) : undefined;
      if (byId) return byId;
    }
    return questionSources[0] ?? answerSources[0] ?? null;
  }, [current, pdfRole, questionSources, answerSources]);

  const activeSourceRole: SourceRole | null = activeSource?.role ?? null;

  const applyLocalPatch = (patch: Partial<FormState>) => {
    setForm((prev) => (prev ? { ...prev, ...patch } : prev));
    setDirty(true);
  };

  const buildPatch = (f: FormState) => ({
    displayNo: f.displayNo.trim(),
    kind: f.kind,
    stem: f.stem.trim(),
    options: f.options.map((o, i) => ({ key: o.key.trim().toUpperCase(), text: o.text.trim(), sortIndex: i })),
    correctKeys: f.correctKeys.map((k) => k.trim().toUpperCase()).filter(Boolean),
    explanation: f.explanation.trim() === '' ? '' : f.explanation,
  });

  const replaceQuestion = (updated: QuestionDto) => {
    setQuestions((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
  };

  const saveDraft = useCallback(
    async (silent: boolean): Promise<QuestionDto | null> => {
      const q = questions.find((x) => x.id === selectedId);
      const f = formRef.current;
      if (!q || !f) return null;
      if (!dirtyRef.current && silent) return q;
      setBusy(true);
      try {
        const updated = await call('save_question_draft', { questionId: q.id, patch: buildPatch(f) });
        replaceQuestion(updated);
        setForm(formFrom(updated));
        setDirty(false);
        if (!silent) toast('草稿已保存', 'success');
        return updated;
      } catch (e) {
        toast(errorMessage(e), 'error');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [questions, selectedId, toast],
  );

  const selectQuestion = async (id: string | null) => {
    if (id === selectedId) return;
    if (dirtyRef.current) {
      const saved = await saveDraft(true);
      if (!saved) return;
    }
    setSelectedId(id);
  };

  const currentIndex = sortedQuestions.findIndex((q) => q.id === selectedId);
  const goRelative = async (delta: number) => {
    if (sortedQuestions.length === 0) return;
    const nextIdx = Math.min(sortedQuestions.length - 1, Math.max(0, (currentIndex < 0 ? 0 : currentIndex) + delta));
    const target = sortedQuestions[nextIdx];
    if (target) await selectQuestion(target.id);
  };

  const confirmCurrent = useCallback(async () => {
    const q = questions.find((x) => x.id === selectedId);
    if (!q) return;
    if (dirtyRef.current) {
      const saved = await saveDraft(true);
      if (!saved) return;
    }
    setBusy(true);
    try {
      await call('confirm_question', { questionId: q.id });
      toast('已确认入库', 'success');
      const list = await call('list_review_questions', { chapterId: chapterId as string, filter });
      setQuestions(list);
      await reloadTree();
      // 自动跳到下一题（按当前排序）
      const ordered = warningsFirst ? [...list].sort((a, b) => Number(b.warnings.length > 0) - Number(a.warnings.length > 0)) : list;
      const idx = ordered.findIndex((x) => x.id === q.id);
      const next = ordered[idx + 1];
      if (next) setSelectedId(next.id);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }, [questions, selectedId, saveDraft, chapterId, filter, warningsFirst, reloadTree, toast]);

  const flagCurrent = async () => {
    const q = current;
    if (!q) return;
    if (dirtyRef.current) {
      const saved = await saveDraft(true);
      if (!saved) return;
    }
    setBusy(true);
    try {
      const updated = await call('flag_question', { questionId: q.id });
      replaceQuestion(updated);
      toast('已标记为存疑，稍后单独核对', 'info');
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const deleteCurrent = async () => {
    const q = current;
    if (!q) return;
    if (!window.confirm(`删除题目「${q.displayNo}」（题干：${q.stem.slice(0, 24)}…）？将标记为删除，不再出现在校对/练习中。`)) return;
    setBusy(true);
    try {
      await call('delete_question', { questionId: q.id });
      toast('已删除该题', 'success');
      await reloadList(null);
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmBatch = async (onlyWarningFree: boolean) => {
    if (!chapterId) return;
    if (!onlyWarningFree) {
      if (!window.confirm('将把本章所有「待校对」题目（包括带 warning 的疑题）批量确认为已入库。\n\n含疑点的题通常需要逐题核对，确定要全部放行吗？')) return;
    }
    setBusy(true);
    try {
      const n = await call('confirm_chapter', { chapterId, onlyWarningFree });
      toast(onlyWarningFree ? `已确认 ${n} 道无疑点题` : `已批量确认 ${n} 道题`, 'success');
      await reloadList(selectedId);
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const runPairing = async () => {
    if (!chapterId) return;
    setBusy(true);
    try {
      const rep = await call('pair_answers', { chapterId });
      setPairReport(rep);
      toast(`答案配对完成：成功 ${rep.matched}，未配对 ${rep.unmatched}，歧义/冲突 ${rep.ambiguous}`, rep.ambiguous + rep.unmatched > 0 ? 'info' : 'success');
      await reloadList(selectedId);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const adoptVersion = async (versionId: string) => {
    const q = current;
    if (!q) return;
    if (dirtyRef.current) {
      if (!window.confirm('当前有未保存的修改，采用新版本会丢弃这些修改，继续吗？')) return;
    }
    setBusy(true);
    try {
      const updated = await call('adopt_question_version', { questionId: q.id, versionId });
      replaceQuestion(updated);
      setForm(formFrom(updated));
      setDirty(false);
      toast('已采用所选版本（原内容已保留为历史快照）', 'success');
      const [cands, vers] = await Promise.all([call('list_question_candidates', { questionId: q.id }), call('list_question_versions', { questionId: q.id })]);
      setCandidates(cands);
      setVersions(vers);
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleMergePick = async (id: string) => {
    if (!mergeMode) return;
    if (!mergeIds.includes(id)) {
      if (dirtyRef.current) {
        const saved = await saveDraft(true);
        if (!saved) return;
      }
      setMergeIds((prev) => [...prev, id]);
    } else {
      setMergeIds((prev) => prev.filter((x) => x !== id));
    }
  };

  const startMergeMode = () => {
    if (!selectedId) return;
    setMergeMode(true);
    setMergeIds([selectedId]);
    toast('合并模式：再点选其他要并入的题（第一道为目标题），然后点「合并所选」', 'info');
  };

  const commitMerge = async () => {
    if (mergeIds.length < 2) {
      toast('请至少选择两道题进行合并', 'error');
      return;
    }
    if (!window.confirm(`将把 ${mergeIds.length} 道题合并为一道（以第一道为目标）：题干/选项/答案/解析/来源合并，其余题删除。继续吗？`)) return;
    setBusy(true);
    try {
      const merged = await call('merge_questions', { sourceIds: mergeIds, targetPatch: {} });
      setMergeMode(false);
      setMergeIds([]);
      toast('合并完成，目标题回到待校对状态', 'success');
      const list = await reloadList(merged.id);
      const foundMerged = list.find((q) => q.id === merged.id);
      if (foundMerged) {
        setForm(formFrom(foundMerged));
        setDirty(false);
      }
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const submitManualPair = async () => {
    const q = current;
    const f = formRef.current;
    if (!q || !f) return;
    const sourceId = manualSourceId || answerSources[0]?.id || '';
    const ps = parseInt(manualStart, 10);
    const pe = parseInt(manualEnd, 10);
    if (!sourceId) return toast('没有可关联的 PDF 文件', 'error');
    if (!Number.isInteger(ps) || !Number.isInteger(pe) || ps < 1 || pe < ps) return toast('页码无效：需 ≥1 且结束页不小于起始页', 'error');
    setBusy(true);
    try {
      const updated = await call('manual_pair_answer', {
        questionId: q.id,
        sourceId,
        pageStart: ps,
        pageEnd: pe,
        excerpt: manualExcerpt.trim() || null,
        correctKeys: f.correctKeys.length > 0 ? f.correctKeys : null,
        explanation: f.explanation.trim() || null,
      });
      replaceQuestion(updated);
      setForm(formFrom(updated));
      setDirty(false);
      setManualOpen(false);
      setManualExcerpt('');
      toast('已手工关联答案来源页', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  // 快捷键：Ctrl+Enter 确认；Ctrl+S 保存；Ctrl+←/→ 上一题/下一题（普通字符键入时不触发）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void confirmCurrent();
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveDraft(false);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        void goRelative(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        void goRelative(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmCurrent, saveDraft]);

  if (!chapterId || !chapter || !material) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="page-title">校对台</div>
            <div className="page-sub">左侧原页对照，右侧编辑题干/选项/答案/解析；疑题优先处理，确认后才进入题库。</div>
          </div>
        </div>
        <div className="empty">
          <div className="empty-title">请先选择要校对的章节</div>
          <div>到「题库」中选中一个有题目的章节（先完成 AI 解析），再回到校对台。</div>
          <button type="button" className="btn btn-primary mt-12" onClick={() => setView('catalog')}>
            去题库
          </button>
        </div>
      </div>
    );
  }

  const counts = {
    pending: chapter.pendingCount,
    flagged: chapter.flaggedCount,
    confirmed: chapter.confirmedCount,
    total: chapter.questionCount,
  };
  const warningCount = questions.filter((q) => q.warnings.length > 0).length;

  const setOptionText = (idx: number, text: string) => {
    if (!form) return;
    applyLocalPatch({ options: form.options.map((o, i) => (i === idx ? { ...o, text } : o)) });
  };
  const setOptionKey = (idx: number, rawKey: string) => {
    if (!form) return;
    const newKey = rawKey.trim().toUpperCase().slice(0, 2);
    const oldKey = form.options[idx].key.toUpperCase();
    const options = form.options.map((o, i) => (i === idx ? { ...o, key: newKey } : o));
    const correctKeys = form.correctKeys.map((k) => (k.toUpperCase() === oldKey ? newKey : k));
    applyLocalPatch({ options, correctKeys });
  };
  const removeOption = (idx: number) => {
    if (!form) return;
    const removed = form.options[idx].key.toUpperCase();
    applyLocalPatch({
      options: form.options.filter((_, i) => i !== idx).map((o, i) => ({ ...o, sortIndex: i })),
      correctKeys: form.correctKeys.filter((k) => k.toUpperCase() !== removed),
    });
  };
  const addOption = () => {
    if (!form) return;
    const used = form.options.map((o) => o.key.toUpperCase());
    const letter = 'ABCDEFGH'.split('').find((c) => !used.includes(c)) ?? `X${form.options.length + 1}`;
    applyLocalPatch({ options: [...form.options, { key: letter, text: '', sortIndex: form.options.length }] });
  };
  const toggleCorrect = (key: string) => {
    if (!form) return;
    const k = key.toUpperCase();
    if (form.kind === 'single_choice') {
      applyLocalPatch({ correctKeys: form.correctKeys[0]?.toUpperCase() === k ? [] : [k] });
    } else {
      applyLocalPatch({ correctKeys: form.correctKeys.map((x) => x.toUpperCase()).includes(k) ? form.correctKeys.filter((x) => x.toUpperCase() !== k) : [...form.correctKeys, k] });
    }
  };

  const sources = [...questionSources, ...answerSources];

  return (
    <div className="review-layout">
      <div className="row row-wrap" style={{ alignItems: 'center' }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>{chapter.title}</div>
          <div className="small muted">
            {material.name} · 共 {counts.total} 题 · 已确认 {counts.confirmed} · 待校对 {counts.pending} · 标疑 {counts.flagged}
          </div>
        </div>
        <div className="spacer" />
        <div className="row row-wrap">
          <select className="select input-sm" style={{ width: 'auto' }} value={filter as string} onChange={(e) => setFilter(e.target.value as ReviewFilter)} aria-label="筛选">
            {FILTERS.map((f) => (
              <option key={f.key as string} value={f.key as string}>
                {f.label}
                {f.key === 'warnings' && questions.length > 0 ? `（${warningCount}）` : ''}
              </option>
            ))}
          </select>
          <label className="checkbox small">
            <input type="checkbox" checked={warningsFirst} onChange={(e) => setWarningsFirst(e.target.checked)} />
            疑题优先
          </label>
          <button type="button" className="btn btn-sm" onClick={() => void runPairing()} disabled={busy} title="按 章 + 题型 + 题号 把答案册答案配到题目">
            答案配对
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void confirmBatch(true)} disabled={busy || counts.pending === 0} title="只确认没有 warning 的待校对题">
            确认无疑点题
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void confirmBatch(false)} disabled={busy || counts.pending === 0} title="显式二次确认后放行含疑点的题">
            全部确认…
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setView('parse')}>
            重解析本章
          </button>
        </div>
      </div>

      {pairReport && (
        <div className="banner banner-info row row-wrap" style={{ marginBottom: 0 }}>
          <span>
            配对结果：成功 <strong>{pairReport.matched}</strong> · 未配对 <strong>{pairReport.unmatched}</strong> · 歧义/冲突 <strong>{pairReport.ambiguous}</strong>
          </span>
          {pairReport.details
            .filter((d) => d.status !== 'matched')
            .slice(0, 6)
            .map((d, i) => (
              <span key={i} className="chip chip-warn">
                题 {d.displayNo}：{d.message ?? d.status}
              </span>
            ))}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPairReport(null)}>
            关闭
          </button>
        </div>
      )}

      {loading && questions.length === 0 ? (
        <div className="empty">加载题目中…</div>
      ) : questions.length === 0 ? (
        <div className="empty">
          <div className="empty-title">{filter === 'all' ? '本章还没有题目' : '当前筛选条件下没有题目'}</div>
          <div>{filter === 'all' ? '请先到「AI 解析」运行本章解析；或切换筛选条件。' : '试试切换筛选条件。'}</div>
          {filter === 'all' && (
            <button type="button" className="btn btn-primary mt-12" onClick={() => setView('parse')}>
              去 AI 解析
            </button>
          )}
        </div>
      ) : (
        <div className="review-body">
          <div className="review-pane pdf">
            <div className="row row-wrap" style={{ marginBottom: 8 }}>
              <div className="row">
                <button type="button" className={`btn btn-sm ${pdfRole === 'question' ? 'active' : ''}`} onClick={() => setPdfRole('question')} disabled={questionSources.length === 0}>
                  题目册
                </button>
                <button type="button" className={`btn btn-sm ${pdfRole === 'answer' ? 'active' : ''}`} onClick={() => setPdfRole('answer')} disabled={answerSources.length === 0} title={answerSources.length === 0 ? '未导入答案册' : '查看答案册原页'}>
                  答案册
                </button>
              </div>
              {activeSource && (
                <span className="small muted">
                  {ROLE_LABELS[activeSource.role]} · {activeSource.fileName}
                </span>
              )}
              <div className="spacer" />
              {current && current.sources.length > 0 && (
                <span className="row" style={{ gap: 4 }}>
                  {current.sources.map((s, i) => (
                    <button
                      key={i}
                      type="button"
                      className="chip chip-btn"
                      onClick={() => {
                        setPdfRole(s.role === 'answer' ? 'answer' : 'question');
                        setPdfPage(s.pageStart);
                      }}
                      title={`跳到${s.role === 'answer' ? '答案' : '题目'}来源页`}
                    >
                      {s.role === 'answer' ? '答案' : s.role === 'mixed' ? '原文' : '题目'} p.{s.pageStart}
                      {s.pageEnd > s.pageStart ? `–${s.pageEnd}` : ''}
                    </button>
                  ))}
                </span>
              )}
            </div>
            {activeSource ? (
              <div style={{ flex: 1, minHeight: 0 }}>
                <PdfViewer key={activeSource.id} sourceId={activeSource.id} page={pdfPage} onPageChange={setPdfPage} height="100%" />
              </div>
            ) : (
              <div className="empty">该资料没有可查看的 PDF</div>
            )}
            {activeSourceRole === 'answer' && pdfRole === 'question' && <div className="small muted mt-8">提示：当前资料只有答案册，已显示答案册页面。</div>}
          </div>

          <div className="review-pane">
            <div className="row row-wrap" style={{ marginBottom: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => void goRelative(-1)} disabled={currentIndex <= 0}>
                ← 上一题
              </button>
              <button type="button" className="btn btn-sm" onClick={() => void goRelative(1)} disabled={currentIndex < 0 || currentIndex >= sortedQuestions.length - 1}>
                下一题 →
              </button>
              <span className="small muted">
                {currentIndex + 1} / {sortedQuestions.length}
              </span>
              <div className="spacer" />
            </div>

            <div className="row" style={{ gap: 4, marginBottom: 8, overflowX: 'auto', paddingBottom: 4 }}>
              {sortedQuestions.map((q, i) => (
                <button
                  key={q.id}
                  type="button"
                  className={`btn btn-sm ${q.id === selectedId ? 'active' : ''} ${mergeIds.includes(q.id) ? 'btn-primary' : ''}`}
                  onClick={() => (mergeMode ? void toggleMergePick(q.id) : void selectQuestion(q.id))}
                  title={`${KIND_LABELS[q.kind]} · ${STATUS_LABELS[q.reviewStatus]}${q.warnings.length ? ` · ${q.warnings.length} 个疑点` : ''}`}
                  style={{ minWidth: 34, padding: '2px 6px', position: 'relative' }}
                >
                  {mergeMode && mergeIds.includes(q.id) ? `${mergeIds.indexOf(q.id) + 1}·` : ''}
                  {q.displayNo}
                  {q.warnings.length > 0 && <span style={{ color: 'var(--warn)', marginLeft: 2 }}>•</span>}
                  {q.reviewStatus === 'confirmed' && <span style={{ color: 'var(--success)', marginLeft: 2 }}>✓</span>}
                  {q.reviewStatus === 'flagged' && <span style={{ color: 'var(--danger)', marginLeft: 2 }}>!</span>}
                  <span style={{ display: 'none' }}>{i}</span>
                </button>
              ))}
            </div>

            {mergeMode && (
              <div className="banner banner-warn row row-wrap">
                <span>合并模式：已选 {mergeIds.length} 题（第 1 个为目标题）。点选其他题加入/取消。</span>
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void commitMerge()} disabled={busy || mergeIds.length < 2}>
                  合并所选（{mergeIds.length}）
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setMergeMode(false);
                    setMergeIds([]);
                  }}
                >
                  退出合并
                </button>
              </div>
            )}

            {current && form && (
              <div className="card" style={{ marginTop: 0 }}>
                <div className="row row-wrap mb-8">
                  <span className={`badge ${STATUS_BADGE[current.reviewStatus]}`}>{STATUS_LABELS[current.reviewStatus]}</span>
                  <span className="badge badge-gray">{KIND_LABELS[current.kind]}</span>
                  {current.confidence !== null && <span className="chip">AI 置信度 {(current.confidence * 100).toFixed(0)}%</span>}
                  <span className="chip">v{current.revision} · {formatDateTime(current.updatedAt)}</span>
                  {dirty && <span className="badge badge-amber">有未保存修改</span>}
                  <div className="spacer" />
                  <button type="button" className="btn btn-sm" onClick={() => void saveDraft(false)} disabled={busy || !dirty}>
                    保存草稿 <span className="kbd">Ctrl+S</span>
                  </button>
                </div>

                {current.warnings.length > 0 && (
                  <div className="row row-wrap mb-8">
                    {current.warnings.map((w: WarningCode) => (
                      <span key={w} className="chip chip-warn">
                        {warningLabel(w)}
                      </span>
                    ))}
                  </div>
                )}

                <div className="row row-wrap" style={{ gap: 10 }}>
                  <label className="field" style={{ width: 110 }}>
                    <span className="field-label">题号</span>
                    <input className="input input-sm" value={form.displayNo} onChange={(e) => applyLocalPatch({ displayNo: e.target.value })} aria-label="题号" />
                  </label>
                  <label className="field" style={{ width: 150 }}>
                    <span className="field-label">题型</span>
                    <select
                      className="select input-sm"
                      value={form.kind}
                      onChange={(e) => {
                        const kind = e.target.value as QuestionKind;
                        const keys = kind === 'single_choice' && form.correctKeys.length > 1 ? form.correctKeys.slice(0, 1) : form.correctKeys;
                        applyLocalPatch({ kind, correctKeys: keys });
                      }}
                      aria-label="题型"
                    >
                      <option value="single_choice">单选题</option>
                      <option value="multiple_choice">多选题</option>
                      <option value="unsupported">非客观题（不自动判分）</option>
                    </select>
                  </label>
                </div>

                <label className="field mt-8">
                  <span className="field-label">题干</span>
                  <textarea className="textarea" value={form.stem} onChange={(e) => applyLocalPatch({ stem: e.target.value })} aria-label="题干" rows={4} />
                </label>

                <div className="mt-8">
                  <div className="row mb-8">
                    <span className="field-label">选项（点左侧字母切换正确项）</span>
                    <div className="spacer" />
                    <button type="button" className="btn btn-sm" onClick={addOption}>
                      ＋ 选项
                    </button>
                  </div>
                  {form.options.length === 0 && <div className="small muted">无选项。{form.kind === 'unsupported' ? '主观题保留题干与解析即可。' : '客观题需要至少 2 个选项（单选通常 4 个）。'}</div>}
                  {form.options.map((o, idx) => {
                    const on = form.correctKeys.map((k) => k.toUpperCase()).includes(o.key.toUpperCase()) && o.key.trim() !== '';
                    return (
                      <div className="option-row" key={idx}>
                        <input className="input input-sm option-key" value={o.key} onChange={(e) => setOptionKey(idx, e.target.value)} aria-label={`选项 ${idx + 1} 字母`} />
                        <button type="button" className={`key-toggle ${on ? 'on' : ''}`} onClick={() => toggleCorrect(o.key)} title="切换为正确答案" aria-label={`选项 ${o.key} 设为正确答案`}>
                          {on ? '✓ 正确' : '设为正确'}
                        </button>
                        <input className="input input-sm grow" value={o.text} onChange={(e) => setOptionText(idx, e.target.value)} aria-label={`选项 ${o.key} 内容`} placeholder="选项内容（不含 A. 前缀）" />
                        <button type="button" className="icon-btn" title="删除选项" onClick={() => removeOption(idx)}>
                          ✕
                        </button>
                      </div>
                    );
                  })}
                  <div className="small muted mt-8">
                    当前正确答案：{form.correctKeys.length > 0 ? form.correctKeys.join('、') : '未设置'}
                    {form.kind === 'single_choice' && '（单选只保留一个）'}
                  </div>
                </div>

                <label className="field mt-12">
                  <span className="field-label">解析（原文解析；没有可留空）</span>
                  <textarea className="textarea" value={form.explanation} onChange={(e) => applyLocalPatch({ explanation: e.target.value })} aria-label="解析" rows={4} />
                </label>

                <div className="divider" />
                <div className="small muted mb-8">原文来源</div>
                {current.sources.map((s, i) => {
                  const src = sources.find((x) => x.id === s.sourceId);
                  return (
                    <div key={i} className="row row-wrap" style={{ marginBottom: 6 }}>
                      <span className={`badge ${s.role === 'answer' ? 'badge-green' : 'badge-blue'}`}>{s.role === 'answer' ? '答案册' : s.role === 'mixed' ? '混排原文' : '题目册'}</span>
                      <span className="small">
                        {src?.fileName ?? s.sourceId.slice(0, 8)} · p.{s.pageStart}
                        {s.pageEnd > s.pageStart ? `–${s.pageEnd}` : ''}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          setPdfRole(s.role === 'answer' ? 'answer' : 'question');
                          setPdfPage(s.pageStart);
                        }}
                      >
                        看原页
                      </button>
                      {s.excerpt && <div className="small muted" style={{ width: '100%' }}>AI 原文片段：「{s.excerpt}」</div>}
                    </div>
                  );
                })}

                {answerSources.length > 0 && (
                  <div className="mt-8">
                    {!manualOpen ? (
                      <button type="button" className="btn btn-sm" onClick={() => { setManualOpen(true); setManualSourceId(answerSources[0]?.id ?? ''); setManualStart(String(current.sources.find((s) => s.role === 'answer')?.pageStart ?? pdfPage)); setManualEnd(String(current.sources.find((s) => s.role === 'answer')?.pageEnd ?? pdfPage)); }}>
                        手工指定答案页…
                      </button>
                    ) : (
                      <div className="banner banner-info" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                        <div className="row row-wrap">
                          <select className="select input-sm" value={manualSourceId} onChange={(e) => setManualSourceId(e.target.value)} aria-label="答案册文件">
                            {answerSources.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.fileName}
                              </option>
                            ))}
                          </select>
                          <input className="input input-sm" style={{ width: 70 }} type="number" min={1} value={manualStart} onChange={(e) => setManualStart(e.target.value)} aria-label="答案起始页" />
                          <span className="small">至</span>
                          <input className="input input-sm" style={{ width: 70 }} type="number" min={1} value={manualEnd} onChange={(e) => setManualEnd(e.target.value)} aria-label="答案结束页" />
                          <input className="input input-sm grow" placeholder="原文片段（可选）" value={manualExcerpt} onChange={(e) => setManualExcerpt(e.target.value)} aria-label="答案原文片段" />
                        </div>
                        <div className="row mt-8">
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => void submitManualPair()} disabled={busy}>
                            确认配对（同时保存当前答案与解析）
                          </button>
                          <button type="button" className="btn btn-sm" onClick={() => setManualOpen(false)}>
                            取消
                          </button>
                          <span className="small muted">答案页将作为「答案册来源」关联到本题</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="divider" />

                <div className="row row-wrap">
                  <button type="button" className="btn btn-primary" onClick={() => void confirmCurrent()} disabled={busy}>
                    确认入库 <span className="kbd">Ctrl+Enter</span>
                  </button>
                  <button type="button" className="btn" onClick={() => void flagCurrent()} disabled={busy}>
                    标疑
                  </button>
                  {!mergeMode ? (
                    <button type="button" className="btn btn-ghost" onClick={startMergeMode} disabled={busy || !selectedId}>
                      合并两题…
                    </button>
                  ) : null}
                  <button type="button" className="btn btn-danger" onClick={() => void deleteCurrent()} disabled={busy}>
                    删除
                  </button>
                  <div className="spacer" />
                  <span className="small muted">Ctrl+←/→ 翻题</span>
                </div>

                {(candidates.length > 0 || versions.length > 0) && (
                  <>
                    <div className="divider" />
                    {candidates.length > 0 && (
                      <div className="mb-8">
                        <div className="small muted mb-8">重解析候选版本（不覆盖当前内容，由你决定是否采用）</div>
                        {candidates.map((c) => (
                          <div key={c.id} className="source-item">
                            <div className="grow">
                              <div className="row row-wrap">
                                <span className="badge badge-blue">候选 题{c.displayNo}</span>
                                <span className="badge badge-gray">{KIND_LABELS[c.kind]}</span>
                                {c.warnings.map((w) => (
                                  <span key={w} className="chip chip-warn">
                                    {warningLabel(w)}
                                  </span>
                                ))}
                                <span className="small muted">p.{c.sources[0]?.pageStart ?? '?'} · {formatDateTime(c.createdAt)}</span>
                              </div>
                              <div className="small mt-8" style={{ whiteSpace: 'pre-wrap' }}>
                                {c.stem.slice(0, 120)}
                                {c.stem.length > 120 ? '…' : ''}
                              </div>
                              <div className="small muted mt-8">
                                选项：{c.options.map((o) => `${o.key}.${o.text}`).join(' / ') || '无'} · 答案：{c.correctKeys.join('、') || '无'}
                              </div>
                            </div>
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => void adoptVersion(c.id)} disabled={busy}>
                              采用此版本
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {versions.length > 0 && (
                      <div>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowVersions((v) => !v)}>
                          {showVersions ? '收起' : '展开'}历史快照（{versions.length}）
                        </button>
                        {showVersions &&
                          versions.slice(0, 12).map((v) => (
                            <div key={v.id} className="row row-wrap" style={{ marginTop: 6 }}>
                              <span className="chip">v{v.revision}</span>
                              <span className="chip">{v.origin}</span>
                              <span className="small muted">{formatDateTime(v.createdAt)}</span>
                              <span className="small grow tree-label">{v.snapshot.stem.slice(0, 40)}…</span>
                              <button type="button" className="btn btn-sm" onClick={() => void adoptVersion(v.id)} disabled={busy}>
                                回滚到此版本
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="small muted" style={{ textAlign: 'right' }}>
        审核状态：已确认的题可被练习；编辑已确认题会回到待校对并保留历史快照；{tree ? '' : ''}
      </div>
    </div>
  );
}
