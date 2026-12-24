import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../app/AppContext';
import Modal from '../../components/Modal';
import PdfViewer from '../../components/pdf/PdfViewer';
import { call, errorMessage } from '../../shared/api';
import type { GradeResult, PracticeFilter, PracticeMode, QuestionDto, QuestionMeta, QuestionTag, SessionAttemptDto, SessionDto, WrongAction } from '../../shared/contracts/domain';
import { KIND_LABELS, MODE_LABELS, TAG_LABELS, WRONG_STATUS_LABELS, formatDateTime, formatPercent } from '../../shared/format';

interface PastItem {
  question: QuestionDto;
  selected: string[];
  result: GradeResult;
  meta: QuestionMeta | null;
}

const SESSION_BADGE: Record<string, string> = { active: 'badge-blue', completed: 'badge-green', abandoned: 'badge-gray' };
const SESSION_LABEL: Record<string, string> = { active: '进行中', completed: '已完成', abandoned: '已放弃' };

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

export default function PracticePage() {
  const { tree, chapterId, findChapter, toast, setView } = useApp();
  const [mode, setMode] = useState<PracticeMode>('practice');
  const [useChapter, setUseChapter] = useState(true);
  const [tag, setTag] = useState<QuestionTag>('important');
  const [count, setCount] = useState(20);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [starting, setStarting] = useState(false);
  const [session, setSession] = useState<SessionDto | null>(null);
  const [current, setCurrent] = useState<QuestionDto | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<GradeResult | null>(null);
  const [meta, setMeta] = useState<QuestionMeta | null>(null);
  const [past, setPast] = useState<PastItem[]>([]);
  const [viewingPast, setViewingPast] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [attempts, setAttempts] = useState<SessionAttemptDto[] | null>(null);
  const [pdfModal, setPdfModal] = useState<{ sourceId: string; page: number } | null>(null);
  const [exhausted, setExhausted] = useState(false);
  const selectedRef = useRef<string[]>([]);
  selectedRef.current = selected;
  const resultRef = useRef<GradeResult | null>(null);
  resultRef.current = result;

  const chapterOptions = useMemo(() => {
    if (!tree) return [];
    const out: { id: string; label: string }[] = [];
    for (const p of tree.platforms) {
      for (const s of p.subjects) {
        for (const m of s.materials) {
          for (const c of m.chapters) {
            if (c.confirmedCount > 0 || c.questionCount > 0) {
              out.push({ id: c.id, label: `${p.name} / ${s.name} / ${m.name} / ${c.title}（已确认 ${c.confirmedCount}）` });
            }
          }
        }
      }
    }
    return out;
  }, [tree]);

  useEffect(() => {
    if (useChapter && !chapterId && chapterOptions.length > 0) {
      // 未选章节时不强制选择
    }
  }, [useChapter, chapterId, chapterOptions.length]);

  const loadSessions = useCallback(async () => {
    try {
      const list = await call('list_sessions', { limit: 20 });
      setSessions(list);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const buildFilter = (): PracticeFilter => {
    const ch = useChapter && chapterId ? chapterId : null;
    const f: PracticeFilter = { chapterId: ch, includePending: false };
    if (mode === 'wrong_only') f.wrongOnly = true;
    if (mode === 'tag_only') f.tag = tag;
    return f;
  };

  const loadMeta = async (questionId: string) => {
    try {
      setMeta(await call('get_question_meta', { questionId }));
    } catch {
      setMeta(null);
    }
  };

  const loadNext = async (sessionId: string) => {
    try {
      const next = await call('get_next_question', { sessionId });
      setCurrent(next);
      setSelected([]);
      setResult(null);
      setViewingPast(null);
      setExhausted(next === null);
      if (next) await loadMeta(next.id);
      else setMeta(null);
      const refreshed = await call('resume_practice', { sessionId });
      setSession(refreshed);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const startOrResume = async () => {
    setStarting(true);
    try {
      const targetCount = mode === 'random' ? count : null;
      const s = await call('start_practice', { filter: buildFilter(), mode, targetCount });
      const wasActive = s.answeredCount > 0;
      setSession(s);
      setPast([]);
      setViewingPast(null);
      setAttempts(null);
      setExhausted(false);
      await loadNext(s.id);
      await loadSessions();
      if (wasActive) toast('已继续上次未完成的练习', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setStarting(false);
    }
  };

  const resume = async (sessionId: string) => {
    try {
      const s = await call('resume_practice', { sessionId });
      setSession(s);
      setPast([]);
      setViewingPast(null);
      setAttempts(null);
      setExhausted(false);
      await loadNext(s.id);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const abandon = async (sessionId: string) => {
    if (!window.confirm('放弃这次未完成的练习？已作答的记录会保留，但不再续刷。')) return;
    try {
      await call('abandon_practice', { sessionId });
      if (session?.id === sessionId) {
        setSession(null);
        setCurrent(null);
      }
      await loadSessions();
      toast('已放弃该练习', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const toggleSelect = (key: string) => {
    if (result || viewingPast !== null || !current) return;
    const k = key.toUpperCase();
    if (current.kind === 'single_choice') {
      setSelected([k]);
    } else {
      setSelected((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
    }
  };

  const submit = useCallback(async () => {
    if (!session || !current || resultRef.current || submitting) return;
    const keys = selectedRef.current;
    if (keys.length === 0) {
      toast('请先选择选项（数字键 1-4 或点击选项）', 'info');
      return;
    }
    setSubmitting(true);
    try {
      const r = await call('submit_answer', { sessionId: session.id, questionId: current.id, selectedKeys: keys });
      setResult(r);
      const refreshed = await call('resume_practice', { sessionId: session.id });
      setSession(refreshed);
      setMeta(await call('get_question_meta', { questionId: current.id }));
      if (r.isCorrect) toast('回答正确', 'success');
      else toast('回答错误，已自动加入错题集', 'error');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  }, [session, current, submitting, toast]);

  const goNext = useCallback(async () => {
    if (!session || !current || !resultRef.current) return;
    const item: PastItem = { question: current, selected: selectedRef.current, result: resultRef.current, meta };
    setPast((prev) => [...prev, item]);
    await loadNext(session.id);
    await loadSessions();
  }, [session, current, meta, loadSessions]);

  const toggleTag = async (t: QuestionTag) => {
    const q = viewingPast !== null ? past[viewingPast]?.question : current;
    if (!q) return;
    const has = meta?.tags.includes(t) ?? false;
    try {
      await call('set_question_tag', { questionId: q.id, tag: t, enabled: !has });
      const m = await call('get_question_meta', { questionId: q.id });
      setMeta(m);
      if (viewingPast !== null) setPast((prev) => prev.map((p, i) => (i === viewingPast ? { ...p, meta: m } : p)));
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const resolveWrong = async (action: WrongAction) => {
    const q = viewingPast !== null ? past[viewingPast]?.question : current;
    if (!q) return;
    try {
      await call('resolve_wrong_item', { questionId: q.id, action });
      const m = await call('get_question_meta', { questionId: q.id });
      setMeta(m);
      if (viewingPast !== null) setPast((prev) => prev.map((p, i) => (i === viewingPast ? { ...p, meta: m } : p)));
      toast(action === 'mastered' ? '已标记为已掌握并移出错题集' : action === 'remove' ? '已移出错题集' : '已保留在错题集', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const goPrev = () => {
    if (past.length === 0) return;
    setViewingPast((v) => (v === null ? past.length - 1 : Math.max(0, v - 1)));
  };
  const goForward = () => {
    setViewingPast((v) => {
      if (v === null) return null;
      return v < past.length - 1 ? v + 1 : null;
    });
  };

  // 键盘操作：数字键选选项、Enter 提交/下一题、← → 翻题
  useEffect(() => {
    if (!session) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || pdfModal) return;
      const view = viewingPast !== null ? past[viewingPast] : null;
      const q = view ? view.question : current;
      const res = view ? view.result : result;
      if (!q) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < q.options.length && !res && viewingPast === null) {
        e.preventDefault();
        toggleSelect(q.options[idx].key);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (res) void goNext();
        else void submit();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goForward();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const viewQuestion = viewingPast !== null ? past[viewingPast]?.question ?? null : current;
  const viewSelected = viewingPast !== null ? past[viewingPast]?.selected ?? [] : selected;
  const viewResult = viewingPast !== null ? past[viewingPast]?.result ?? null : result;
  const viewMeta = viewingPast !== null ? past[viewingPast]?.meta ?? null : meta;
  const viewingHistory = viewingPast !== null;

  const showAttempts = async () => {
    if (!session) return;
    try {
      setAttempts(await call('list_session_attempts', { sessionId: session.id }));
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  if (!session) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="page-title">刷题</div>
            <div className="page-sub">默认练习模式：作答后立即显示对错与解析。单选按唯一正确项判分；多选须选项完全一致才得分（少选/多选/错选均不得分）。</div>
          </div>
        </div>
        <div className="practice-layout">
          <div className="card">
            <div className="card-title">开始练习</div>
            <label className="field mb-12">
              <span className="field-label">模式</span>
              <select className="select" value={mode} onChange={(e) => setMode(e.target.value as PracticeMode)} aria-label="练习模式">
                <option value="practice">章节顺序（默认，支持断点续刷）</option>
                <option value="random">随机抽题（可设题数）</option>
                <option value="wrong_only">只刷错题</option>
                <option value="tag_only">只刷标记题</option>
              </select>
            </label>
            <label className="checkbox mb-8">
              <input type="checkbox" checked={useChapter} onChange={(e) => setUseChapter(e.target.checked)} disabled={!chapterId} />
              限定到当前选中章节{chapterId && findChapter(chapterId) ? `：${findChapter(chapterId)?.chapter.title}` : '（未选择章节）'}
            </label>
            {!useChapter && <div className="small muted mb-8">不限定章节：将按 平台→科目→资料→章节 顺序练全部已确认题。</div>}
            {mode === 'tag_only' && (
              <label className="field mb-12">
                <span className="field-label">标记类型</span>
                <select className="select" value={tag} onChange={(e) => setTag(e.target.value as QuestionTag)} aria-label="标记类型">
                  <option value="important">★ 重点</option>
                  <option value="doubtful">? 存疑</option>
                  <option value="mastered">✓ 已掌握</option>
                </select>
              </label>
            )}
            {mode === 'random' && (
              <label className="field mb-12">
                <span className="field-label">随机题数</span>
                <input className="input" type="number" min={1} max={500} value={count} onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))} aria-label="随机题数" />
              </label>
            )}
            <button type="button" className="btn btn-primary btn-lg" style={{ width: '100%' }} disabled={starting} onClick={() => void startOrResume()}>
              {starting ? '正在准备题目…' : '开始 / 继续练习'}
            </button>
            {chapterOptions.length === 0 && (
              <div className="banner banner-warn mt-12">
                还没有已确认的题目。请先导入 PDF → AI 解析 → 在校对台确认入库。
                <button type="button" className="btn btn-sm" onClick={() => setView('catalog')}>
                  去题库
                </button>
              </div>
            )}
            <div className="small muted mt-12">
              快捷键：<span className="kbd">1</span>~<span className="kbd">4</span> 选择选项，<span className="kbd">Enter</span> 提交 / 下一题，<span className="kbd">←</span> <span className="kbd">→</span> 翻看已答题目。
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              <span>练习记录</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadSessions()}>
                刷新
              </button>
            </div>
            {sessions.length === 0 && <div className="small muted">还没有练习记录。</div>}
            {sessions.length > 0 && (
              <table className="table">
                <thead>
                  <tr>
                    <th>开始时间</th>
                    <th>模式</th>
                    <th>状态</th>
                    <th>进度</th>
                    <th>正确率</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id}>
                      <td className="small">{formatDateTime(s.createdAt)}</td>
                      <td>{MODE_LABELS[s.mode] ?? s.mode}</td>
                      <td>
                        <span className={`badge ${SESSION_BADGE[s.status]}`}>{SESSION_LABEL[s.status]}</span>
                      </td>
                      <td>
                        {s.answeredCount}/{s.totalQuestions}
                      </td>
                      <td>{s.answeredCount > 0 ? formatPercent(s.correctCount / s.answeredCount) : '—'}</td>
                      <td>
                        {s.status === 'active' && (
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => void resume(s.id)}>
                            继续
                          </button>
                        )}
                        {s.status === 'active' && (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void abandon(s.id)}>
                            放弃
                          </button>
                        )}
                        {s.status !== 'active' && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => {
                              setSession(s);
                              setCurrent(null);
                              setResult(null);
                              setPast([]);
                              setViewingPast(null);
                              void (async () => {
                                try {
                                  setAttempts(await call('list_session_attempts', { sessionId: s.id }));
                                } catch (e) {
                                  toast(errorMessage(e), 'error');
                                }
                              })();
                            }}
                          >
                            查看作答
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    );
  }

  const finished = !viewQuestion && (exhausted || session.status === 'completed' || session.status === 'abandoned');

  return (
    <div className="page">
      <div className="page-head" style={{ marginBottom: 10 }}>
        <div>
          <div className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            练习中
            <span className="badge badge-blue">{MODE_LABELS[session.mode] ?? session.mode}</span>
          </div>
          <div className="page-sub">
            已答 {session.answeredCount}/{session.totalQuestions} · 正确 {session.correctCount}
            {session.answeredCount > 0 ? ` · 正确率 ${formatPercent(session.correctCount / session.answeredCount)}` : ''}
            {session.status !== 'active' ? ' · 本次练习已结束' : ''}
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => void showAttempts()}>
            作答记录
          </button>
          <button type="button" className="btn btn-sm" onClick={() => { setSession(null); setCurrent(null); setAttempts(null); void loadSessions(); }}>
            返回练习列表
          </button>
        </div>
      </div>

      <div className="card">
        <div className="progress">
          <div className={`progress-bar ${session.status === 'completed' ? 'success' : ''}`} style={{ width: `${session.totalQuestions > 0 ? Math.round((session.answeredCount / session.totalQuestions) * 100) : 0}%` }} />
        </div>

        {attempts && (
          <div className="mt-12">
            <div className="row mb-8">
              <strong>本次作答记录</strong>
              <div className="spacer" />
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAttempts(null)}>
                收起
              </button>
            </div>
            {attempts.length === 0 ? (
              <div className="small muted">暂无作答记录。</div>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>作答时间</th>
                    <th>题号</th>
                    <th>我的答案</th>
                    <th>结果</th>
                  </tr>
                </thead>
                <tbody>
                  {attempts.map((a, i) => (
                    <tr key={i}>
                      <td className="small">{formatDateTime(a.answeredAt)}</td>
                      <td>题 {a.displayNo}</td>
                      <td>{a.selectedKeys.join('、')}</td>
                      <td>{a.isCorrect ? <span className="badge badge-green">正确</span> : <span className="badge badge-red">错误</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="divider" />
          </div>
        )}

        {finished && (
          <div className="empty mt-12">
            <div className="empty-title">{session.status === 'completed' || session.correctCount > 0 ? '本次练习完成' : '没有更多可作答的题目'}</div>
            <div>
              共 {session.totalQuestions} 题，已答 {session.answeredCount} 题，正确 {session.correctCount} 题
              {session.answeredCount > 0 ? `（正确率 ${formatPercent(session.correctCount / session.answeredCount)}）` : ''}
            </div>
            <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
              <button type="button" className="btn btn-primary" onClick={() => { setSession(null); setCurrent(null); void loadSessions(); }}>
                返回练习列表
              </button>
              <button type="button" className="btn" onClick={() => setView('stats')}>
                查看统计
              </button>
            </div>
          </div>
        )}

        {viewQuestion && (
          <div className="mt-12">
            <div className="row row-wrap mb-8">
              {viewingHistory && <span className="badge badge-gray">回看第 {past.length - (past.length - 1 - (viewingPast ?? 0))} 题</span>}
              {viewingHistory && <span className="badge badge-amber">历史作答（只读）</span>}
              <span className="badge badge-gray">{KIND_LABELS[viewQuestion.kind]}</span>
              <span className="chip">题 {viewQuestion.displayNo}</span>
              {viewQuestion.warnings.length > 0 && <span className="chip chip-warn" title={viewQuestion.warnings.join('、')}>含 AI 疑点（已入库）</span>}
              <div className="spacer" />
              <button type="button" className={`btn btn-sm ${viewMeta?.tags.includes('important') ? 'active' : ''}`} onClick={() => void toggleTag('important')}>
                {TAG_LABELS.important}
              </button>
              <button type="button" className={`btn btn-sm ${viewMeta?.tags.includes('doubtful') ? 'active' : ''}`} onClick={() => void toggleTag('doubtful')}>
                {TAG_LABELS.doubtful}
              </button>
              <button type="button" className={`btn btn-sm ${viewMeta?.tags.includes('mastered') ? 'active' : ''}`} onClick={() => void toggleTag('mastered')}>
                {TAG_LABELS.mastered}
              </button>
            </div>

            <div className="question-stem">{viewQuestion.stem}</div>

            <div>
              {viewQuestion.options.map((o, idx) => {
                const isSel = viewSelected.map((k) => k.toUpperCase()).includes(o.key.toUpperCase());
                const isCorrectKey = viewQuestion.correctKeys.map((k) => k.toUpperCase()).includes(o.key.toUpperCase());
                let cls = 'answer-option';
                if (viewResult) {
                  if (isCorrectKey) cls += ' correct';
                  else if (isSel) cls += ' wrong';
                } else if (isSel) {
                  cls += ' selected';
                }
                return (
                  <button key={o.key} type="button" className={cls} onClick={() => toggleSelect(o.key)} disabled={!!viewResult || viewingHistory} aria-pressed={isSel}>
                    <span className="option-letter">{o.key}</span>
                    <span className="grow" style={{ whiteSpace: 'pre-wrap' }}>
                      <span className="small muted" style={{ marginRight: 6 }}>
                        {idx + 1}
                      </span>
                      {o.text}
                    </span>
                  </button>
                );
              })}
            </div>

            {!viewResult && !viewingHistory && (
              <div className="row row-wrap mt-16">
                <button type="button" className="btn btn-primary btn-lg" onClick={() => void submit()} disabled={submitting || selected.length === 0}>
                  {submitting ? '提交中…' : '提交答案'} <span className="kbd">Enter</span>
                </button>
                <span className="small muted">
                  已选：{selected.length > 0 ? selected.join('、') : '无'}（{viewQuestion.kind === 'multiple_choice' ? '多选：需全部选对才得分' : '单选'}）
                </span>
              </div>
            )}

            {viewResult && (
              <>
                <div className={`result-panel ${viewResult.isCorrect ? 'result-correct' : 'result-wrong'}`}>
                  <div className="row row-wrap">
                    <strong style={{ fontSize: 16 }}>{viewResult.isCorrect ? '✓ 回答正确' : '✕ 回答错误'}</strong>
                    <span className="chip">我的答案：{viewResult.selectedKeys.join('、') || '未作答'}</span>
                    <span className="chip">正确答案：{viewResult.correctKeys.join('、') || '（缺失）'}</span>
                    <span className="badge badge-gray">错题状态：{WRONG_STATUS_LABELS[viewResult.wrongStatus]}</span>
                    {viewResult.wrongCount > 0 && <span className="small muted">累计错误 {viewResult.wrongCount} 次</span>}
                    {viewResult.duplicate && <span className="badge badge-gray">重复提交（未重复计分）</span>}
                  </div>
                  {!viewResult.isCorrect && viewMeta?.wrongStatus === 'active' && (
                    <div className="row row-wrap mt-8">
                      <span className="small">已自动加入错题集，后续可选择：</span>
                      <button type="button" className="btn btn-sm" onClick={() => void resolveWrong('mastered')}>
                        已掌握，移出
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void resolveWrong('keep')}>
                        保留在错题集（重新激活）
                      </button>
                    </div>
                  )}
                  {viewResult.isCorrect && viewMeta?.wrongStatus === 'mastered' && (
                    <div className="row mt-8">
                      <span className="small">这道题原先在错题集中，已标记为「已掌握」。</span>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void resolveWrong('keep')}>
                        重新放回错题集
                      </button>
                    </div>
                  )}
                  {viewResult.isCorrect && viewMeta?.wrongStatus === 'active' && (
                    <div className="row row-wrap mt-8">
                      <span className="small">这道题答对了，但仍保留在错题集：</span>
                      <button type="button" className="btn btn-sm" onClick={() => void resolveWrong('mastered')}>
                        已掌握，移出
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void resolveWrong('remove')}>
                        移出错题集
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void resolveWrong('keep')}>
                        保留
                      </button>
                    </div>
                  )}
                </div>
                <div className="explanation-box">
                  <div className="small muted mb-8">解析</div>
                  {viewResult.explanation && viewResult.explanation.trim() ? viewResult.explanation : '（原题未提供解析）'}
                </div>
              </>
            )}

            <div className="row row-wrap mt-16">
              {viewingHistory ? (
                <>
                  <button type="button" className="btn" onClick={goPrev} disabled={(viewingPast ?? 0) <= 0}>
                    ← 更早
                  </button>
                  <button type="button" className="btn" onClick={goForward}>
                    {viewingPast !== null && viewingPast < past.length - 1 ? '下一题 →' : '回到当前题 →'}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn" onClick={goPrev} disabled={past.length === 0}>
                    ← 上一题
                  </button>
                  {viewResult && (
                    <button type="button" className="btn btn-primary btn-lg" onClick={() => void goNext()}>
                      {exhausted || session.status === 'completed' ? '下一题' : '下一题'} <span className="kbd">Enter</span>
                    </button>
                  )}
                </>
              )}
              <div className="spacer" />
              {viewQuestion.sources.length > 0 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const src = viewQuestion.sources.find((s) => s.role !== 'answer') ?? viewQuestion.sources[0];
                    setPdfModal({ sourceId: src.sourceId, page: src.pageStart });
                  }}
                >
                  看原文（第 {viewQuestion.sources.find((s) => s.role !== 'answer')?.pageStart ?? viewQuestion.sources[0].pageStart} 页）
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {pdfModal && (
        <Modal title="原文出处" onClose={() => setPdfModal(null)} wide>
          <div style={{ height: '72vh' }}>
            <PdfViewer sourceId={pdfModal.sourceId} page={pdfModal.page} height="100%" />
          </div>
        </Modal>
      )}
    </div>
  );
}
