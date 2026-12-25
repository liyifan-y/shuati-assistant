import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findChapterInTree, useApp } from '../../app/AppContext';
import Modal from '../../components/Modal';
import PdfViewer from '../../components/pdf/PdfViewer';
import { call, errorMessage } from '../../shared/api';
import {
  isObjectiveKind,
  isSubjectiveKind,
  isTrueFalseKind,
  type CatalogueTree,
  type GradeResult,
  type PracticeFilter,
  type PracticeMode,
  type QuestionDto,
  type QuestionMeta,
  type QuestionTag,
  type SessionAttemptDto,
  type SessionDto,
  type SheetItemDto,
  type WrongAction,
} from '../../shared/contracts/domain';
import {
  KIND_BADGES,
  KIND_LABELS,
  MODE_LABELS,
  TAG_LABELS,
  TRUE_FALSE_OPTIONS,
  WRONG_STATUS_LABELS,
  formatAnswerKeys,
  formatDateTime,
  formatPercent,
} from '../../shared/format';
import ChapterTreePicker from './ChapterTreePicker';

const SESSION_BADGE: Record<string, string> = { active: 'badge-blue', completed: 'badge-green', abandoned: 'badge-gray' };
const SESSION_LABEL: Record<string, string> = { active: '进行中', completed: '已完成', abandoned: '已放弃' };

/**
 * 把一次练习会话还原成「目录 / 章节」：会话只保存了筛选条件（chapterId 等），
 * 展示时按当前目录树解析成 学科 / 平台 / 科目 + 章节标题；章节已被删除或未限定章节时给出说明。
 */
function sessionScope(s: SessionDto, tree: CatalogueTree | null): { chapter: string; path: string } {
  const f = s.filter ?? {};
  if (f.chapterId) {
    const loc = findChapterInTree(tree, f.chapterId);
    if (loc) {
      return {
        chapter: loc.chapter.title,
        path: `${loc.discipline.name} / ${loc.platform.name} / ${loc.subject.name}`,
      };
    }
    return { chapter: '（原章节已删除）', path: '' };
  }
  if (tree && (f.platformId || f.subjectId || f.materialId)) {
    for (const d of tree.disciplines) {
      for (const p of d.platforms) {
        if (f.platformId && p.id !== f.platformId) continue;
        for (const sub of p.subjects) {
          if (f.subjectId && sub.id !== f.subjectId) continue;
          if (f.materialId && !sub.materials.some((m) => m.id === f.materialId)) continue;
          return { chapter: '全部章节', path: `${d.name} / ${p.name} / ${sub.name}` };
        }
      }
    }
  }
  return { chapter: '全部章节', path: '' };
}

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

interface ReviewState {
  question: QuestionDto;
  grade: GradeResult;
  meta: QuestionMeta;
}

/** 最近一次练习的范围：有章节 → 章节 id；全库练习 → null；没有可参考的历史 → undefined（由页面取第一个有题章节） */
function lastPracticedScope(sessions: SessionDto[], tree: CatalogueTree | null): string | null | undefined {
  if (!tree) return undefined;
  for (const s of sessions) {
    const f = s.filter ?? {};
    if (f.chapterId) {
      const loc = findChapterInTree(tree, f.chapterId);
      if (loc && loc.chapter.questionCount > 0) return f.chapterId;
      continue;
    }
    return null;
  }
  return undefined;
}

export default function PracticePage() {
  const { tree, toast, setView } = useApp();
  const [mode, setMode] = useState<PracticeMode>('practice');
  /** 刷题范围：undefined=尚未初始化；null=不限章节；字符串=章节 id */
  const [practiceChapterId, setPracticeChapterId] = useState<string | null | undefined>(undefined);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [scopeFromHistoryApplied, setScopeFromHistoryApplied] = useState(false);
  const [tag, setTag] = useState<QuestionTag>('important');
  const [count, setCount] = useState(20);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [showAbandoned, setShowAbandoned] = useState(false);
  const [starting, setStarting] = useState(false);
  const [session, setSession] = useState<SessionDto | null>(null);
  const [current, setCurrent] = useState<QuestionDto | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [subjectiveText, setSubjectiveText] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [result, setResult] = useState<GradeResult | null>(null);
  const [meta, setMeta] = useState<QuestionMeta | null>(null);
  const [sheet, setSheet] = useState<SheetItemDto[]>([]);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [attempts, setAttempts] = useState<SessionAttemptDto[] | null>(null);
  const [pdfModal, setPdfModal] = useState<{ sourceId: string; page: number } | null>(null);
  const [exhausted, setExhausted] = useState(false);
  const selectedRef = useRef<string[]>([]);
  selectedRef.current = selected;
  const resultRef = useRef<GradeResult | null>(null);
  resultRef.current = result;
  const subjectiveRef = useRef('');
  subjectiveRef.current = subjectiveText;
  const revealedRef = useRef(false);
  revealedRef.current = revealed;

  const chapterOptions = useMemo(() => {
    if (!tree) return [];
    const out: { id: string; label: string; questionCount: number }[] = [];
    for (const d of tree.disciplines) {
      for (const p of d.platforms) {
        for (const s of p.subjects) {
          for (const m of s.materials) {
            for (const c of m.chapters) {
              if (c.questionCount > 0) {
                out.push({
                  id: c.id,
                  label: `${d.name} / ${p.name} / ${s.name} / ${c.title}（${c.questionCount} 题）`,
                  questionCount: c.questionCount,
                });
              }
            }
          }
        }
      }
    }
    return out;
  }, [tree]);

  const firstChapterId = chapterOptions.length > 0 ? chapterOptions[0].id : null;

  // 还没有任何选择时，先落到第一个有题目的章节，保证「开始练习」随时可用
  useEffect(() => {
    if (practiceChapterId !== undefined || !sessionsLoaded) return;
    setPracticeChapterId(firstChapterId);
  }, [practiceChapterId, sessionsLoaded, firstChapterId]);

  // 练习记录加载完后：默认选中「上一次刷题的章节」（只应用一次；之后手动切换不会被覆盖）
  useEffect(() => {
    if (!sessionsLoaded || !tree || scopeFromHistoryApplied) return;
    setScopeFromHistoryApplied(true);
    const fromHistory = lastPracticedScope(sessions, tree);
    setPracticeChapterId(fromHistory !== undefined ? fromHistory : firstChapterId);
  }, [sessionsLoaded, tree, sessions, scopeFromHistoryApplied, firstChapterId]);

  const activeChapterId = practiceChapterId === undefined ? firstChapterId : practiceChapterId;

  // 读取设置里的默认刷题模式与随机题数（读取失败时用内置默认）
  useEffect(() => {
    let alive = true;
    call('get_settings')
      .then((s) => {
        if (!alive || !s) return;
        if (s.defaultMode) setMode(s.defaultMode);
        if (s.defaultPracticeCount) setCount(Math.min(500, Math.max(1, Number(s.defaultPracticeCount) || 20)));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const list = await call('list_sessions', { limit: 20 });
      setSessions(list ?? []);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSessionsLoaded(true);
    }
  }, [toast]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const buildFilter = (): PracticeFilter => {
    const f: PracticeFilter = { chapterId: activeChapterId, includePending: false };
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

  const loadSheet = async (sessionId: string) => {
    try {
      const items = await call('get_session_sheet', { sessionId });
      setSheet(items ?? []);
    } catch {
      setSheet([]);
    }
  };

  const loadNext = async (sessionId: string) => {
    try {
      const next = await call('get_next_question', { sessionId });
      setCurrent(next);
      setSelected([]);
      setSubjectiveText('');
      setRevealed(false);
      setResult(null);
      setReview(null);
      setExhausted(next === null);
      if (next) await loadMeta(next.id);
      else setMeta(null);
      const refreshed = await call('resume_practice', { sessionId });
      setSession(refreshed);
      await loadSheet(sessionId);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const openSession = async (s: SessionDto) => {
    setSession(s);
    setAttempts(null);
    setReview(null);
    setCurrent(null);
    setResult(null);
    setSelected([]);
    setSubjectiveText('');
    setRevealed(false);
    setExhausted(false);
    if (s.status === 'active') {
      await loadNext(s.id);
    } else {
      setExhausted(true);
      setMeta(null);
      await loadSheet(s.id);
    }
  };

  const startOrResume = async () => {
    setStarting(true);
    try {
      const targetCount = mode === 'random' ? count : null;
      const s = await call('start_practice', { filter: buildFilter(), mode, targetCount });
      const wasActive = s.answeredCount > 0;
      await openSession(s);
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
      await openSession(s);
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
        setReview(null);
      }
      await loadSessions();
      toast('已放弃该练习', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const removeSession = async (s: SessionDto) => {
    if (!window.confirm('删除这条练习记录？该次作答明细会一并删除（不影响题目和错题集）')) return;
    try {
      await call('delete_practice_session', { sessionId: s.id });
      await loadSessions();
      toast('已删除练习记录', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const viewQuestion = review ? review.question : current;
  const viewResult = review ? review.grade : result;
  const viewMeta = review ? review.meta : meta;
  const viewingHistory = review !== null;
  const viewSelected = review ? review.grade.selectedKeys : selected;
  const viewSubjectiveAnswer = review ? review.grade.userAnswer ?? '' : subjectiveText;
  const viewingSubjective = viewQuestion ? isSubjectiveKind(viewQuestion.kind) : false;
  /** 判断题没有 A–D 选项，统一渲染固定的「正确(T) / 错误(F)」两个选项 */
  const viewOptions = viewQuestion
    ? isTrueFalseKind(viewQuestion.kind)
      ? TRUE_FALSE_OPTIONS
      : viewQuestion.options
    : [];

  const toggleSelect = (key: string) => {
    if (result || viewingHistory || !current || !isObjectiveKind(current.kind)) return;
    const k = key.toUpperCase();
    if (current.kind === 'single_choice' || current.kind === 'true_false') {
      setSelected([k]);
    } else {
      setSelected((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
    }
  };

  const submit = useCallback(async () => {
    if (!session || !current || resultRef.current || submitting) return;
    const keys = selectedRef.current;
    if (keys.length === 0) {
      toast(current.kind === 'true_false' ? '请先选择「正确」或「错误」' : '请先选择选项（数字键 1-4 或点击选项）', 'info');
      return;
    }
    setSubmitting(true);
    try {
      const r = await call('submit_answer', {
        sessionId: session.id,
        questionId: current.id,
        selectedKeys: keys,
        selfCorrect: null,
        userAnswer: null,
      });
      setResult(r);
      const refreshed = await call('resume_practice', { sessionId: session.id });
      setSession(refreshed);
      setMeta(await call('get_question_meta', { questionId: current.id }));
      await loadSheet(session.id);
      if (r.isCorrect) toast('回答正确', 'success');
      else toast('回答错误，已自动加入错题集', 'error');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  }, [session, current, submitting, toast]);

  const submitSubjective = useCallback(
    async (judgedCorrect: boolean) => {
      if (!session || !current || !isSubjectiveKind(current.kind) || resultRef.current || submitting) return;
      if (!revealedRef.current) {
        toast('请先点击「查看参考答案」再自评', 'info');
        return;
      }
      setSubmitting(true);
      try {
        const text = subjectiveRef.current.trim();
        const r = await call('submit_answer', {
          sessionId: session.id,
          questionId: current.id,
          selectedKeys: [],
          selfCorrect: judgedCorrect,
          userAnswer: text.length > 0 ? text : null,
        });
        setResult(r);
        const refreshed = await call('resume_practice', { sessionId: session.id });
        setSession(refreshed);
        setMeta(await call('get_question_meta', { questionId: current.id }));
        await loadSheet(session.id);
        if (r.isCorrect) toast('已记为做对', 'success');
        else toast('已记为做错，已自动加入错题集', 'error');
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setSubmitting(false);
      }
    },
    [session, current, submitting, toast],
  );

  /** 跳到答题卡里的某道「未作答」题目直接作答/查看（不要求按顺序，也不必先提交当前题） */
  const switchToQuestion = useCallback(
    async (item: SheetItemDto) => {
      if (!session || reviewLoading) return;
      setReviewLoading(true);
      try {
        const [q, m] = await Promise.all([
          call('get_question', { questionId: item.questionId }),
          call('get_question_meta', { questionId: item.questionId }),
        ]);
        setReview(null);
        setCurrent(q);
        setMeta(m);
        setSelected([]);
        setSubjectiveText('');
        setRevealed(false);
        setResult(null);
        setExhausted(false);
        setAttempts(null);
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setReviewLoading(false);
      }
    },
    [session, reviewLoading, toast],
  );

  /** 从 index 之后找下一道未作答的题（到末尾则从头找；都答完返回 null） */
  const nextUnansweredAfter = useCallback(
    (index: number): SheetItemDto | null => {
      for (let i = index + 1; i < sheet.length; i += 1) {
        if (!sheet[i].answered) return sheet[i];
      }
      for (let i = 0; i < sheet.length; i += 1) {
        if (!sheet[i].answered) return sheet[i];
      }
      return null;
    },
    [sheet],
  );

  const goNext = useCallback(async () => {
    if (!session || !current || !resultRef.current) return;
    const idx = sheet.findIndex((s) => s.questionId === current.id);
    const next = nextUnansweredAfter(idx);
    if (next && next.questionId !== current.id) {
      await switchToQuestion(next);
      return;
    }
    await loadNext(session.id);
    await loadSessions();
  }, [session, current, sheet, nextUnansweredAfter, switchToQuestion]);

  const openReview = useCallback(
    async (item: SheetItemDto) => {
      if (!session || !item.answered || reviewLoading) return;
      if (current && result && item.questionId === current.id) {
        setReview(null);
        return;
      }
      if (review && review.question.id === item.questionId) return;
      setReviewLoading(true);
      try {
        const [q, m] = await Promise.all([call('get_question', { questionId: item.questionId }), call('get_question_meta', { questionId: item.questionId })]);
        const grade: GradeResult = {
          questionId: q.id,
          sessionId: session.id,
          isCorrect: item.isCorrect ?? false,
          selectedKeys: item.selectedKeys,
          correctKeys: q.correctKeys,
          explanation: q.explanation,
          userAnswer: item.userAnswer,
          wrongStatus: m.wrongStatus,
          wrongCount: m.wrongCount,
          duplicate: false,
          questionRevision: item.questionRevision ?? q.revision,
        };
        setReview({ question: q, grade, meta: m });
        setAttempts(null);
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setReviewLoading(false);
      }
    },
    [session, current, result, review, reviewLoading, toast],
  );

  /** 答题卡点击：已答 → 只读回看；未答 → 直接切过去作答/查看（当前题则从回看返回） */
  const jumpToItem = useCallback(
    (item: SheetItemDto) => {
      if (!session || reviewLoading) return;
      if (item.answered) {
        void openReview(item);
        return;
      }
      if (current && current.id === item.questionId) {
        setReview(null);
        return;
      }
      if (session.status !== 'active') return;
      void switchToQuestion(item);
    },
    [session, reviewLoading, current, openReview, switchToQuestion],
  );

  const toggleTag = async (t: QuestionTag) => {
    const q = viewQuestion;
    if (!q) return;
    const has = viewMeta?.tags.includes(t) ?? false;
    try {
      await call('set_question_tag', { questionId: q.id, tag: t, enabled: !has });
      const m = await call('get_question_meta', { questionId: q.id });
      if (review) setReview({ ...review, meta: m });
      else setMeta(m);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const resolveWrong = async (action: WrongAction) => {
    const q = viewQuestion;
    if (!q) return;
    try {
      await call('resolve_wrong_item', { questionId: q.id, action });
      const m = await call('get_question_meta', { questionId: q.id });
      if (review) setReview({ ...review, meta: m });
      else setMeta(m);
      await loadSheet(session?.id ?? '');
      toast(action === 'mastered' ? '已标记为已掌握并移出错题集' : action === 'remove' ? '已移出错题集' : '已保留在错题集', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  // 答题卡导航：作答中可切到任意题（未答→作答，已答→回看）；回看模式在已作答题之间前后翻阅
  const anchorSheetIndex = (() => {
    if (review) return sheet.findIndex((s) => s.questionId === review.question.id);
    if (current) return sheet.findIndex((s) => s.questionId === current.id);
    return sheet.length;
  })();

  const goPrev = () => {
    if (reviewLoading) return;
    if (!review && current) {
      // 作答中：回到上一道题（未答的切过去继续作答，已答的进入只读回看）
      for (let i = anchorSheetIndex - 1; i >= 0; i -= 1) {
        const it = sheet[i];
        if (!it || it.questionId === current.id) continue;
        if (it.answered) void openReview(it);
        else void switchToQuestion(it);
        return;
      }
      return;
    }
    for (let i = anchorSheetIndex - 1; i >= 0; i -= 1) {
      if (sheet[i]?.answered) {
        void openReview(sheet[i]);
        return;
      }
    }
  };

  // 当前题还没提交时：可跳过本题去看下一道未作答的题（绕回前面未做的题）
  const nextUnanswered = (() => {
    if (!current || result) return null;
    for (let i = anchorSheetIndex + 1; i < sheet.length; i += 1) {
      if (!sheet[i].answered && sheet[i].questionId !== current.id) return sheet[i];
    }
    for (let i = 0; i < anchorSheetIndex; i += 1) {
      if (!sheet[i].answered) return sheet[i];
    }
    return null;
  })();

  const skipCurrent = () => {
    if (nextUnanswered) void switchToQuestion(nextUnanswered);
  };

  const nextAnsweredItem = (() => {
    for (let i = anchorSheetIndex + 1; i < sheet.length; i += 1) {
      if (sheet[i]?.answered) return sheet[i];
    }
    return null;
  })();

  const goForward = () => {
    if (reviewLoading) return;
    if (review) {
      if (nextAnsweredItem) {
        void openReview(nextAnsweredItem);
      } else if (current) {
        setReview(null);
      }
    }
  };

  const hasPrevAnswered = sheet.some((s, i) => i < anchorSheetIndex && s.answered);
  const hasPrevItem = review ? hasPrevAnswered : sheet.some((_, i) => i < anchorSheetIndex);
  const canGoForward = review !== null && (nextAnsweredItem !== null || current !== null);

  // 键盘操作：数字键选选项、Enter 提交/下一题、← → 在已答题间回看/回当前题
  useEffect(() => {
    if (!session) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || pdfModal) return;
      const q = viewQuestion;
      const res = viewResult;
      if (!q) return;
      const idx = Number(e.key) - 1;
      const keyOptions = isTrueFalseKind(q.kind) ? TRUE_FALSE_OPTIONS : q.options;
      if (idx >= 0 && idx < keyOptions.length && isObjectiveKind(q.kind) && !res && !viewingHistory) {
        e.preventDefault();
        toggleSelect(keyOptions[idx].key);
        return;
      }
      if (e.key === 'Enter') {
        if (review) {
          e.preventDefault();
          goForward();
          return;
        }
        if (!q || !isObjectiveKind(q.kind)) {
          // 主观题：Enter 不直接提交（避免在输入框中/看答案前误触），有结果时 Enter 进入下一题
          if (res && !viewingHistory) {
            e.preventDefault();
            void goNext();
          }
          return;
        }
        e.preventDefault();
        if (res) void goNext();
        else void submit();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        if (review) {
          e.preventDefault();
          goForward();
        } else if (res && !viewingHistory && isObjectiveKind(q.kind)) {
          e.preventDefault();
          void goNext();
        } else if (!res && !viewingHistory) {
          // 未提交当前题时，→ 也可跳到下一道未作答的题
          e.preventDefault();
          skipCurrent();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const showAttempts = async (sessionId?: string) => {
    const sid = sessionId ?? session?.id;
    if (!sid) return;
    try {
      setAttempts(await call('list_session_attempts', { sessionId: sid }));
      await loadSheet(sid);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const abandonedCount = sessions.filter((s) => s.status === 'abandoned').length;
  /** 默认不展示已放弃的记录（勾选「显示已放弃」才展示；展示后也可删除） */
  const visibleSessions = showAbandoned ? sessions : sessions.filter((s) => s.status !== 'abandoned');

  /** 返回起始页：把选章节目录同步到刚才练习的章节（即「上一次刷题的章节」）并刷新练习记录 */
  const backToList = () => {
    const f = session?.filter;
    if (f) {
      if (f.chapterId) {
        const loc = findChapterInTree(tree, f.chapterId);
        if (loc && loc.chapter.questionCount > 0) setPracticeChapterId(f.chapterId);
      } else {
        setPracticeChapterId(null);
      }
    }
    setSession(null);
    setCurrent(null);
    setReview(null);
    setAttempts(null);
    void loadSessions();
  };

  if (!session) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="page-title">刷题</div>
            <div className="page-sub">
              单选题、判断题按唯一正确项判分，多选题须选项完全一致才得分（少选/多选/错选均不得分）；计算分析题、综合题、简答题查看参考答案后自评对错。练习中可用右侧「答题卡」回看已答题目。
            </div>
          </div>
        </div>
        <div className="practice-layout">
          <div className="card">
            <div className="card-title">开始练习</div>
            <div className="field-label mb-8">选择章节（默认选中上一次刷题的章节）</div>
            {scopeFromHistoryApplied ? (
              <ChapterTreePicker tree={tree} selectedChapterId={activeChapterId} onSelect={(id) => setPracticeChapterId(id)} />
            ) : (
              <div className="chapter-picker">
                <div className="small muted" style={{ padding: 6 }}>
                  正在读取练习记录…
                </div>
              </div>
            )}
            <label className="field mb-12">
              <span className="field-label">模式</span>
              <select className="select" value={mode} onChange={(e) => setMode(e.target.value as PracticeMode)} aria-label="练习模式">
                <option value="practice">章节顺序（默认，支持断点续刷）</option>
                <option value="random">随机抽题（可设题数）</option>
                <option value="wrong_only">只刷错题</option>
                <option value="tag_only">只刷标记题</option>
              </select>
            </label>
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
                还没有题目。请先在题库页新建章节并上传题目与答案文件（PDF / Word），助手解析入库后即可刷题。
                <button type="button" className="btn btn-sm" onClick={() => setView('catalog')}>
                  去题库
                </button>
              </div>
            )}
            <div className="small muted mt-12">
              快捷键：<span className="kbd">1</span>~<span className="kbd">4</span> 选择选项，<span className="kbd">Enter</span> 提交 / 下一题，<span className="kbd">←</span> 上一题，<span className="kbd">→</span> 跳过本题 / 回看已答题目；也可以直接点右侧答题卡任意题号切换。
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              <span>练习记录</span>
              <span className="row" style={{ gap: 8 }}>
                {abandonedCount > 0 && (
                  <label className="checkbox small" style={{ margin: 0, fontWeight: 400 }} title="默认隐藏已放弃的记录；勾选后可查看或删除">
                    <input
                      type="checkbox"
                      checked={showAbandoned}
                      onChange={(e) => setShowAbandoned(e.target.checked)}
                      aria-label="显示已放弃"
                    />
                    显示已放弃（{abandonedCount}）
                  </label>
                )}
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => void loadSessions()}>
                  刷新
                </button>
              </span>
            </div>
            {sessions.length === 0 && <div className="small muted">还没有练习记录。</div>}
            {sessions.length > 0 && visibleSessions.length === 0 && (
              <div className="small muted">
                没有进行中或已完成的练习记录；已放弃的 {abandonedCount} 条已隐藏（勾选上方「显示已放弃」可查看或删除）。
              </div>
            )}
            {visibleSessions.length > 0 && (
              <table className="table session-table">
                <thead>
                  <tr>
                    <th>开始时间</th>
                    <th>目录 / 章节</th>
                    <th>模式</th>
                    <th>状态</th>
                    <th>进度</th>
                    <th>正确率</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visibleSessions.map((s) => {
                    const scope = sessionScope(s, tree);
                    return (
                      <tr key={s.id}>
                        <td className="small">{formatDateTime(s.createdAt)}</td>
                        <td className="session-scope">
                          <div className="session-scope-title">{scope.chapter}</div>
                          {scope.path && <div className="small muted">{scope.path}</div>}
                        </td>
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
                                setReview(null);
                                setSheet([]);
                                setExhausted(true);
                                void showAttempts(s.id);
                              }}
                            >
                              查看作答
                            </button>
                          )}
                          {s.status !== 'active' && (
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void removeSession(s)}>
                              删除
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    );
  }

  const finished = !viewQuestion && (exhausted || session.status === 'completed' || session.status === 'abandoned');
  const sessionLocation = sessionScope(session, tree);
  const currentSheetIndex = current ? sheet.findIndex((s) => s.questionId === current.id) : -1;
  const answeredCount = sheet.filter((s) => s.answered).length;
  const sheetCorrect = sheet.filter((s) => s.isCorrect).length;

  return (
    <div className="page">
      <div className="page-head" style={{ marginBottom: 10 }}>
        <div>
          <div className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            练习中
            <span className="badge badge-blue">{MODE_LABELS[session.mode] ?? session.mode}</span>
          </div>
          <div className="page-sub">
            <span className="session-scope-inline">
              {sessionLocation.path ? `${sessionLocation.path} / ` : ''}
              <strong>{sessionLocation.chapter}</strong>
            </span>
            {' · '}已答 {session.answeredCount}/{session.totalQuestions} · 正确 {session.correctCount}
            {session.answeredCount > 0 ? ` · 正确率 ${formatPercent(session.correctCount / session.answeredCount)}` : ''}
            {session.status !== 'active' ? ' · 本次练习已结束' : ''}
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => void showAttempts()}>
            作答记录
          </button>
          <button type="button" className="btn btn-sm" onClick={backToList}>
            返回练习列表
          </button>
        </div>
      </div>

      <div className="practice-run-layout">
        <div className="card">
          <div className="progress">
            <div
              className={`progress-bar ${session.status === 'completed' ? 'success' : ''}`}
              style={{ width: `${session.totalQuestions > 0 ? Math.round((session.answeredCount / session.totalQuestions) * 100) : 0}%` }}
            />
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
                        <td>
                          {isObjectiveKind(a.kind)
                            ? formatAnswerKeys(a.kind, a.selectedKeys)
                            : a.userAnswer
                              ? `${a.userAnswer.replace(/\s+/g, ' ').slice(0, 36)}${a.userAnswer.length > 36 ? '…' : ''}`
                              : '—'}
                        </td>
                        <td>
                          {a.isCorrect ? (
                            <span className="badge badge-green">{isSubjectiveKind(a.kind) ? '自评正确' : '正确'}</span>
                          ) : (
                            <span className="badge badge-red">{isSubjectiveKind(a.kind) ? '自评错误' : '错误'}</span>
                          )}
                        </td>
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
              {sheet.some((s) => s.answered) && <div className="small muted mt-8">点右侧「答题卡」里的任意题号，可以回看已答题目、答案与解析。</div>}
              <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
                <button type="button" className="btn btn-primary" onClick={backToList}>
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
                {viewingHistory && <span className="badge badge-amber">回看已答题目（只读）</span>}
                <span className={`badge ${KIND_BADGES[viewQuestion.kind]}`}>{KIND_LABELS[viewQuestion.kind]}</span>
                <span className="chip">题 {viewQuestion.displayNo}</span>
                {!viewingHistory && result && current && <span className="badge badge-blue">当前题</span>}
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

              {viewQuestion && isObjectiveKind(viewQuestion.kind) && (
                <div>
                  {viewOptions.map((o, idx) => {
                    const isSel = viewSelected.map((k) => k.toUpperCase()).includes(o.key.toUpperCase());
                    const isCorrectKey = viewQuestion.correctKeys.map((k) => k.toUpperCase()).includes(o.key.toUpperCase());
                    let cls = 'answer-option';
                    if (viewResult) {
                      if (isCorrectKey) cls += ' correct';
                      else if (isSel) cls += ' wrong';
                    } else if (isSel) {
                      cls += ' selected';
                    }
                    const tf = isTrueFalseKind(viewQuestion.kind);
                    return (
                      <button
                        key={o.key}
                        type="button"
                        className={cls}
                        onClick={() => toggleSelect(o.key)}
                        disabled={!!viewResult || viewingHistory}
                        aria-pressed={isSel}
                      >
                        {!tf && <span className="option-letter">{o.key}</span>}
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
              )}

              {viewingSubjective && (
                <div className="subjective-box">
                  {!viewingHistory && !viewResult && (
                    <>
                      <div className="small muted mb-8">
                        计算分析题 / 综合题 / 简答题不自动判分：可以先写下自己的答案（仅保存在本机），再查看参考答案自评对错。
                      </div>
                      <textarea
                        className="textarea subjective-input"
                        rows={7}
                        placeholder="我的答案 / 解答过程（可选，不写也可以直接看参考答案）"
                        value={subjectiveText}
                        onChange={(e) => setSubjectiveText(e.target.value)}
                        aria-label="我的答案"
                        disabled={revealed}
                      />
                      {!revealed ? (
                        <div className="row row-wrap mt-12">
                          <button type="button" className="btn btn-primary btn-lg" onClick={() => setRevealed(true)}>
                            查看参考答案
                          </button>
                          <span className="small muted" style={{ alignSelf: 'center' }}>
                            看完参考答案后，选择「我做对了」或「我做错了」记入统计与错题集
                          </span>
                        </div>
                      ) : (
                        <div className="row row-wrap mt-12">
                          <button type="button" className="btn btn-primary btn-lg" onClick={() => void submitSubjective(true)} disabled={submitting}>
                            {submitting ? '提交中…' : '✓ 我做对了'}
                          </button>
                          <button type="button" className="btn btn-danger btn-lg" onClick={() => void submitSubjective(false)} disabled={submitting}>
                            ✕ 我做错了（加入错题集）
                          </button>
                          <span className="small muted" style={{ alignSelf: 'center' }}>
                            对照下方参考答案自评
                          </span>
                        </div>
                      )}
                    </>
                  )}
                  {viewingHistory && viewSubjectiveAnswer.trim() && (
                    <div className="explanation-box" style={{ marginTop: 0 }}>
                      <div className="small muted mb-8">我的作答（仅本机保存）</div>
                      {viewSubjectiveAnswer}
                    </div>
                  )}
                </div>
              )}

              {!viewResult && !viewingHistory && isObjectiveKind(viewQuestion.kind) && (
                <div className="row row-wrap mt-16">
                  <button type="button" className="btn btn-primary btn-lg" onClick={() => void submit()} disabled={submitting || selected.length === 0}>
                    {submitting ? '提交中…' : '提交答案'} <span className="kbd">Enter</span>
                  </button>
                  <span className="small muted">
                    已选：{selected.length > 0 ? formatAnswerKeys(viewQuestion.kind, selected) : '无'}（
                    {viewQuestion.kind === 'multiple_choice' ? '多选：需全部选对才得分' : viewQuestion.kind === 'true_false' ? '判断题：正确 / 错误' : '单选'}）
                  </span>
                </div>
              )}

              {viewingSubjective && !viewingHistory && revealed && !viewResult && (
                <div className="explanation-box">
                  <div className="small muted mb-8">参考答案 / 解析</div>
                  {viewQuestion.explanation && viewQuestion.explanation.trim() ? viewQuestion.explanation : '（原题未提供参考答案）'}
                </div>
              )}

              {viewResult && (
                <>
                  <div className={`result-panel ${viewResult.isCorrect ? 'result-correct' : 'result-wrong'}`}>
                    <div className="row row-wrap">
                      {viewingSubjective ? (
                        <strong style={{ fontSize: 16 }}>{viewResult.isCorrect ? '✓ 自评：做对了' : '✕ 自评：做错了'}</strong>
                      ) : (
                        <strong style={{ fontSize: 16 }}>{viewResult.isCorrect ? '✓ 回答正确' : '✕ 回答错误'}</strong>
                      )}
                      {viewingSubjective ? (
                        <>
                          <span className="chip">题型：{KIND_LABELS[viewQuestion.kind]}</span>
                          {viewSubjectiveAnswer.trim() && (
                            <span className="chip" title={viewSubjectiveAnswer}>
                              我的作答：{viewSubjectiveAnswer.replace(/\s+/g, ' ').slice(0, 24)}
                              {viewSubjectiveAnswer.replace(/\s+/g, ' ').length > 24 ? '…' : ''}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="chip">我的答案：{formatAnswerKeys(viewQuestion.kind, viewResult.selectedKeys) || '未作答'}</span>
                          <span className="chip">正确答案：{formatAnswerKeys(viewQuestion.kind, viewResult.correctKeys) || '（缺失）'}</span>
                        </>
                      )}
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
                    <div className="small muted mb-8">{viewingSubjective ? '参考答案 / 解析' : '解析'}</div>
                    {viewResult.explanation && viewResult.explanation.trim() ? viewResult.explanation : '（原题未提供解析）'}
                  </div>
                </>
              )}

              <div className="row row-wrap mt-16">
                {viewingHistory ? (
                  <>
                    <button type="button" className="btn" onClick={goPrev} disabled={!hasPrevAnswered || reviewLoading}>
                      ← 上一题
                    </button>
                    <button type="button" className="btn" onClick={goForward} disabled={!canGoForward || reviewLoading}>
                      {nextAnsweredItem ? '下一题 →' : current ? '回到当前题 →' : '下一题 →'}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="btn" onClick={goPrev} disabled={!hasPrevItem || reviewLoading}>
                      ← 上一题
                    </button>
                    {!viewResult && (
                      <button
                        type="button"
                        className="btn"
                        onClick={skipCurrent}
                        disabled={!nextUnanswered || reviewLoading}
                        title="不提交本题，先切换到下一道未作答的题目"
                      >
                        跳过本题 →
                      </button>
                    )}
                    {viewResult && (
                      <button type="button" className="btn btn-primary btn-lg" onClick={() => void goNext()}>
                        {currentSheetIndex >= 0 && currentSheetIndex < sheet.length - 1 ? '下一题' : '完成练习'} <span className="kbd">Enter</span>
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

        <aside className="card sheet-card" aria-label="答题卡">
          <div className="card-title" style={{ marginBottom: 8 }}>
            <span>答题卡</span>
            <span className="small muted">
              {answeredCount}/{sheet.length} · 对 {sheetCorrect}
            </span>
          </div>
          <div className="sheet-sub small muted mb-8">点任意题号：未答的可跳过去作答或查看，已答的可回看答案与解析（不用等当前题提交）。</div>
          <div className="sheet-grid">
            {sheet.map((item, i) => {
              const isViewing = review !== null && review.question.id === item.questionId;
              const isCurrent = !review && current !== null && current.id === item.questionId;
              const isAnswered = item.answered;
              let cls = 'sheet-btn';
              if (isAnswered) cls += item.isCorrect ? ' sheet-correct' : ' sheet-wrong';
              else cls += ' sheet-unanswered';
              if (isCurrent) cls += ' sheet-current';
              if (isViewing) cls += ' sheet-viewing';
              const stateText = !isAnswered
                ? '未作答'
                : `${isSubjectiveKind(item.kind) ? '自评' : ''}${item.isCorrect ? '正确' : '错误'}，点击回看`;
              const hintText = !isAnswered ? (isCurrent ? '当前题' : '点击切到该题作答/查看') : '点击回看';
              return (
                <button
                  key={item.questionId}
                  type="button"
                  className={cls}
                  onClick={() => jumpToItem(item)}
                  disabled={reviewLoading}
                  title={`第 ${i + 1} 题 · 题 ${item.displayNo} · ${KIND_LABELS[item.kind]} · ${stateText} · ${hintText}`}
                  aria-label={`答题卡第 ${i + 1} 题，题 ${item.displayNo}，${KIND_LABELS[item.kind]}，${stateText}${isCurrent ? '，当前题' : ''}`}
                  aria-current={isCurrent || isViewing ? 'true' : undefined}
                >
                  {item.displayNo}
                </button>
              );
            })}
          </div>
          <div className="sheet-legend small muted mt-12">
            <span><i className="sheet-dot dot-correct" /> 正确</span>
            <span><i className="sheet-dot dot-wrong" /> 错误</span>
            <span><i className="sheet-dot dot-current" /> 当前</span>
            <span><i className="sheet-dot dot-unanswered" /> 未答</span>
          </div>
          <div className="small muted mt-8">计算分析题 / 综合题 / 简答题按「自评」结果着色。</div>
        </aside>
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
