import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { InboxUploadDto } from '../../shared/contracts/domain';
import { formatDateTime } from '../../shared/format';

/** 整本科目上传时自动创建的占位章节名：不含「第X章」，助手解析时按整书自动分章后会把占位章节删掉 */
export const WHOLE_CHAPTER_TITLE = '整本上传（待解析）';
const WHOLE_VALUE = '__whole__';

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

interface ChapterOption {
  id: string;
  materialId: string;
  title: string;
  questionCount: number;
  confirmedCount: number;
  pageStart: number;
  pageEnd: number;
}

interface SubjectOption {
  id: string;
  platformId: string;
  label: string;
  disciplineName: string;
  platformName: string;
  subjectName: string;
  chapters: ChapterOption[];
  questionCount: number;
}

export default function UploadPanel() {
  const {
    tree,
    subjectId,
    setSubjectId,
    chapterId,
    materialId,
    setChapterId,
    setMaterialId,
    reloadTree,
    toast,
    setView,
  } = useApp();
  const [questionPath, setQuestionPath] = useState('');
  const [answerPath, setAnswerPath] = useState('');
  const [uploads, setUploads] = useState<InboxUploadDto[]>([]);
  const [loadingUploads, setLoadingUploads] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [justUploadedId, setJustUploadedId] = useState<string | null>(null);
  const [busyDelete, setBusyDelete] = useState<string | null>(null);
  // 刚为整本上传创建的占位章节（尚未 reloadTree 前先记在本地，用于展示上传记录）
  const [newPlaceholder, setNewPlaceholder] = useState<{ subjectId: string; chapterId: string } | null>(null);
  const pollRef = useRef<number | null>(null);

  // 按「学科 / 平台 / 科目」列出全部科目（含暂无章节的空科目，空科目可整本上传），科目下挂它的章节供第二级选择
  const subjectOptions = useMemo<SubjectOption[]>(() => {
    if (!tree) return [];
    const out: SubjectOption[] = [];
    for (const d of tree.disciplines) {
      for (const p of d.platforms) {
        for (const s of p.subjects) {
          const chapters: ChapterOption[] = s.materials.flatMap((m) =>
            m.chapters.map((c) => ({
              id: c.id,
              materialId: c.materialId,
              title: c.title,
              questionCount: c.questionCount,
              confirmedCount: c.confirmedCount,
              pageStart: c.pageStart,
              pageEnd: c.pageEnd,
            })),
          );
          out.push({
            id: s.id,
            platformId: p.id,
            label: `${d.name} / ${p.name} / ${s.name}`,
            disciplineName: d.name,
            platformName: p.name,
            subjectName: s.name,
            chapters,
            questionCount: chapters.reduce((n, c) => n + c.questionCount, 0),
          });
        }
      }
    }
    return out;
  }, [tree]);

  /** 当前选中的章节（属于哪个科目，由 chapterId 反查） */
  const selectedFoo = useMemo(() => {
    if (!chapterId) return null;
    for (const subject of subjectOptions) {
      const chapter = subject.chapters.find((c) => c.id === chapterId);
      if (chapter) return { subject, chapter };
    }
    return null;
  }, [subjectOptions, chapterId]);

  /** 当前目标科目：选了章节就是章节所属科目，否则取单独选中的科目（可为空科目） */
  const targetSubject = useMemo<SubjectOption | null>(() => {
    if (selectedFoo) return selectedFoo.subject;
    if (!subjectId) return null;
    return subjectOptions.find((s) => s.id === subjectId) ?? null;
  }, [selectedFoo, subjectId, subjectOptions]);

  const selectedChapter = selectedFoo?.chapter ?? null;
  /** 科目下还没有题目：可以不选具体章节，按「整本科目」上传（助手按 PDF 里的第X章自动分章） */
  const blankSubject = !!targetSubject && targetSubject.questionCount === 0;
  const wholeActive = !!targetSubject && !selectedChapter && blankSubject;
  const targetReady = !!selectedChapter || wholeActive;

  /** 该科目下已有的占位章节（待解析的整本上传） */
  const existingPlaceholder = useMemo(
    () => targetSubject?.chapters.find((c) => c.title === WHOLE_CHAPTER_TITLE) ?? null,
    [targetSubject],
  );
  const placeholderChapterId =
    existingPlaceholder?.id ??
    (newPlaceholder && targetSubject && newPlaceholder.subjectId === targetSubject.id ? newPlaceholder.chapterId : null);
  /** 当前上传记录要按哪个章节去查：选中的章节，或整本上传的占位章节 */
  const listChapterId = selectedChapter?.id ?? (wholeActive ? placeholderChapterId : null);

  const loadUploads = useCallback(
    async (chapter: string | null, silent = false) => {
      if (!chapter) {
        setUploads([]);
        return;
      }
      if (!silent) setLoadingUploads(true);
      try {
        const list = await call('list_inbox_uploads', { chapterId: chapter });
        setUploads(Array.isArray(list) ? list : []);
      } catch (e) {
        if (!silent) toast(errorMessage(e), 'error');
      } finally {
        if (!silent) setLoadingUploads(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    setJustUploadedId(null);
    void loadUploads(listChapterId);
  }, [listChapterId, loadUploads]);

  // 有「待解析」上传时后台每 5 秒刷新一次，助手处理完（状态变已入库）无需手动刷新页面
  useEffect(() => {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (!listChapterId || !uploads.some((u) => u.status === 'pending')) return;
    pollRef.current = window.setInterval(() => {
      void (async () => {
        try {
          const raw = await call('list_inbox_uploads', { chapterId: listChapterId });
          const list = Array.isArray(raw) ? raw : [];
          const stillPending = list.some((u) => u.status === 'pending');
          setUploads(list);
          if (!stillPending) {
            setNewPlaceholder(null);
            await reloadTree();
            toast('收件箱里的资料已解析入库，题库已刷新', 'success');
          }
        } catch {
          /* 轮询失败静默，下次再试 */
        }
      })();
    }, 5000);
    return () => {
      if (pollRef.current) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [listChapterId, uploads, reloadTree, toast]);

  const pickPdf = async (kind: 'question' | 'answer') => {
    let picked: string | string[] | null = null;
    try {
      picked = (await open({ multiple: false, filters: [{ name: 'PDF 或 Word 文件', extensions: ['pdf', 'docx', 'doc'] }] })) as string | string[] | null;
    } catch (e) {
      toast(`无法打开文件选择框：${errorMessage(e)}`, 'error');
      return;
    }
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    if (kind === 'question') setQuestionPath(path);
    else setAnswerPath(path);
  };

  /** 第一级：选择科目（学科 / 平台 / 科目）。若当前章节属于该科目则保留，否则清空章节等第二级选择 */
  const pickSubject = (subjectIdValue: string) => {
    const so = subjectOptions.find((x) => x.id === subjectIdValue);
    if (!so) {
      setSubjectId(null);
      setChapterId(null);
      setMaterialId(null);
      return;
    }
    setSubjectId(so.id);
    if (selectedChapter && so.chapters.some((c) => c.id === selectedChapter.id)) return;
    setChapterId(null);
    setMaterialId(null);
  };

  /** 第二级：选择具体章节，或选择「整本科目」（仅暂无题目的科目可选） */
  const pickChapter = (chapterIdValue: string) => {
    if (chapterIdValue === WHOLE_VALUE) {
      if (blankSubject) {
        setChapterId(null);
        setMaterialId(null);
      }
      return;
    }
    const ch = targetSubject?.chapters.find((c) => c.id === chapterIdValue);
    if (!ch) {
      setChapterId(null);
      return;
    }
    setChapterId(ch.id);
    if (materialId !== ch.materialId) setMaterialId(ch.materialId);
  };

  const submit = async () => {
    if (!targetSubject) {
      toast('请先选择目标科目', 'error');
      return;
    }
    if (!targetReady) {
      toast('请选择目标章节', 'error');
      return;
    }
    if (!questionPath.trim()) {
      toast('请先选择题目文件（PDF 或 Word）', 'error');
      return;
    }
    if (!answerPath.trim()) {
      toast('请先选择答案文件（PDF 或 Word）', 'error');
      return;
    }
    setSubmitting(true);
    try {
      let chapterIdToUse = selectedChapter?.id ?? null;
      if (!chapterIdToUse) {
        // 整本科目：复用已有占位章节，没有就自动建一个（解析入库后助手会把它替换成按「第X章」拆出的真实章节）
        let placeholderId = existingPlaceholder?.id ?? placeholderChapterId;
        if (!placeholderId) {
          const created = await call('create_chapter_entry', {
            platformId: targetSubject.platformId,
            subjectId: targetSubject.id,
            title: WHOLE_CHAPTER_TITLE,
          });
          placeholderId = created.id;
          setNewPlaceholder({ subjectId: targetSubject.id, chapterId: created.id });
        }
        chapterIdToUse = placeholderId;
      }
      const dto = await call('submit_inbox_upload', {
        chapterId: chapterIdToUse,
        questionPath: questionPath.trim(),
        answerPath: answerPath.trim(),
      });
      setJustUploadedId(dto.id);
      setQuestionPath('');
      setAnswerPath('');
      await loadUploads(chapterIdToUse);
      if (!selectedChapter) {
        // 整本上传：刷新目录，让占位章节「整本上传（待解析）」显示出来，明白资料已挂在哪个科目下等待解析
        await reloadTree();
      }
      toast('已上传到收件箱，等待助手解析入库', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const removeUpload = async (u: InboxUploadDto) => {
    const tip = u.status === 'pending' ? '删除这条上传记录及收件箱里的文件？（不影响已入库题目）' : '删除这条上传记录（不影响已入库题目，收件箱原件将清理）？';
    if (!window.confirm(tip)) return;
    setBusyDelete(u.id);
    try {
      await call('delete_inbox_upload', { id: u.id });
      await loadUploads(listChapterId);
      toast('已删除上传记录', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyDelete(null);
    }
  };

  const refreshAll = async () => {
    await Promise.all([reloadTree(), loadUploads(listChapterId)]);
    toast('已刷新', 'info');
  };

  const canSubmit = targetReady && questionPath.trim().length > 0 && answerPath.trim().length > 0 && !submitting;

  if (subjectOptions.length === 0) {
    return (
      <div className="card">
        <div className="empty">
          <div className="empty-title">还没有科目</div>
          <div>先在左侧按 学科 → 平台 → 科目 → 章节 建好目录：点右上角「＋ 学科」，再在学科行点「＋平台」、平台行点「＋科目」。</div>
          <div className="small muted mt-8">例如：注册会计师 → 斯尔 → 会计。选好科目即可上传题目与答案文件（支持 PDF / Word；新科目可直接整本上传自动分章，已有科目的资料按章节上传）。</div>
        </div>
      </div>
    );
  }

  const crumb = targetSubject
    ? `${targetSubject.disciplineName} / ${targetSubject.platformName} / ${targetSubject.subjectName}`
    : '';
  const headingTitle = selectedChapter
    ? selectedChapter.title
    : targetSubject
      ? wholeActive
        ? '整本科目（自动分章入库）'
        : '请选择要解析到哪一章'
      : '选择科目与章节并上传题目与答案';
  const headingHint = selectedChapter
    ? selectedChapter.questionCount > 0
      ? `已有 ${selectedChapter.questionCount} 题（已确认 ${selectedChapter.confirmedCount}）· 页码 p.${selectedChapter.pageStart}–${selectedChapter.pageEnd}`
      : '本章还没有题目：上传题目与答案文件后，告诉助手解析入库。'
    : targetSubject
      ? wholeActive
        ? '该科目下暂无题目：上传整本题目与答案文件（支持 PDF / Word），助手会按 PDF 里的「第X章」自动拆章入库。'
        : `该科目已有 ${targetSubject.questionCount} 题（${targetSubject.chapters.length} 章），请选择要解析到的具体章节；若整本资料是新科目，请先在左侧新建一个科目。`
      : '从左侧目录点选科目或章节，或在下方依次选择「目标科目」和「目标章节」。';

  const statusText = !targetSubject
    ? '请先选择目标科目'
    : !targetReady
      ? '请选择目标章节'
      : !questionPath || !answerPath
        ? '选好题目文件和答案文件（PDF / Word）后即可上传'
        : wholeActive
          ? `将上传到：${crumb} / 整本科目（按「第X章」自动分章）`
          : `将上传到：${crumb} / ${selectedChapter?.title ?? ''}`;

  const chapterSelectValue = selectedChapter ? selectedChapter.id : wholeActive ? WHOLE_VALUE : '';

  return (
    <div className="upload-panel">
      <div className="card">
        <div className="row row-wrap" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            {targetSubject ? (
              <>
                <div className="small muted">{crumb}</div>
                <div className="page-title" style={{ fontSize: 20, marginTop: 2 }}>
                  {headingTitle}
                </div>
                <div className="small muted mt-8">{headingHint}</div>
              </>
            ) : (
              <>
                <div className="page-title" style={{ fontSize: 20 }}>
                  {headingTitle}
                </div>
                <div className="small muted mt-8">{headingHint}</div>
              </>
            )}
          </div>
          <div className="row">
            {selectedChapter && selectedChapter.questionCount > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setView('editor')} title="去改题：编辑答案与解析">
                去改题
              </button>
            )}
            {selectedChapter && selectedChapter.questionCount > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setView('practice')} title="去刷这一章">
                去刷题
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void refreshAll()}>
              刷新
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>上传题目与答案</span>
          <span className="small muted">文件只复制到本机数据目录，不会上传到网络</span>
        </div>

        <div className="upload-pick-grid">
          <label className="field">
            <span className="field-label">① 目标科目（学科 / 平台 / 科目）</span>
            <select className="select" value={targetSubject?.id ?? ''} onChange={(e) => pickSubject(e.target.value)} aria-label="目标科目">
              <option value="">请选择科目…</option>
              {subjectOptions.map((so) => (
                <option key={so.id} value={so.id}>
                  {so.label}（{so.chapters.length > 0 ? `${so.chapters.length} 章` : '暂无章节，可整本上传'}）
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">② 目标章节（解析到哪一章；暂无题目的科目可选「整本科目」）</span>
            <select
              className="select"
              value={chapterSelectValue}
              disabled={!targetSubject}
              onChange={(e) => pickChapter(e.target.value)}
              aria-label="目标章节"
            >
              <option value="">{targetSubject ? '请选择章节…' : '请先选择科目'}</option>
              {blankSubject && <option value={WHOLE_VALUE}>整本科目（按 PDF 里的「第X章」自动分章入库）</option>}
              {targetSubject?.chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}（{c.questionCount} 题）
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="upload-file-row">
          <div className="grow">
            <div className="field-label">题目文件（PDF / Word，必需）</div>
            <div className={`upload-file-name ${questionPath ? '' : 'muted'}`} title={questionPath || undefined}>
              {questionPath ? baseName(questionPath) : '尚未选择题目册 PDF / Word'}
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void pickPdf('question')} disabled={submitting}>
            选择题目的文件
          </button>
          {questionPath && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setQuestionPath('')} disabled={submitting}>
              清除
            </button>
          )}
        </div>

        <div className="upload-file-row">
          <div className="grow">
            <div className="field-label">答案文件（PDF / Word，必需）</div>
            <div className={`upload-file-name ${answerPath ? '' : 'muted'}`} title={answerPath || undefined}>
              {answerPath ? baseName(answerPath) : '尚未选择答案册 PDF / Word（含答案与解析）'}
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void pickPdf('answer')} disabled={submitting}>
            选择答案的文件
          </button>
          {answerPath && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAnswerPath('')} disabled={submitting}>
              清除
            </button>
          )}
        </div>

        <div className="row row-wrap mt-12">
          <button type="button" className="btn btn-primary btn-lg" onClick={() => void submit()} disabled={!canSubmit}>
            {submitting ? '正在上传…' : '上传到收件箱'}
          </button>
          <span className="small muted">{statusText}</span>
        </div>

        <div className="banner banner-info mt-12 upload-hint">
          <div>
            <strong>怎么入库：</strong>① 选科目 → ② 选章节（新科目可选「整本科目」，按 PDF 里的「第X章」自动分章）→ ③ 选题目、答案文件（PDF 或 Word）→ ④ 点「上传到收件箱」 → ⑤ 对助手说「把收件箱里的资料解析入库」。Word 文件由助手用本机 Word 转成 PDF 后解析。
            <br />
            助手解析完成后，这里的状态会变成「已入库」，左侧题目数自动更新；可以整本上传到新科目，也可以一章一个文件。
          </div>
        </div>
        {justUploadedId && (
          <div className="banner banner-success mt-12" role="status">
            已上传并等待解析入库：请对助手说「把收件箱里的资料解析入库」，处理完成后本页会自动刷新。
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">
          <span>{selectedChapter ? '本章上传记录' : wholeActive ? '整本科目上传记录' : '上传记录'}</span>
          <span className="small muted">{uploads.length > 0 ? `${uploads.length} 条` : ''}</span>
        </div>
        {!targetSubject && <div className="small muted">选择科目与章节后查看对应的上传记录。</div>}
        {targetSubject && !targetReady && <div className="small muted">选择目标章节后查看该章的上传记录。</div>}
        {targetReady && loadingUploads && uploads.length === 0 && <div className="small muted">加载中…</div>}
        {targetReady && !loadingUploads && uploads.length === 0 && (
          <div className="small muted">
            {wholeActive
              ? '还没有上传记录。整本科目上传后，占位章节「整本上传（待解析）」会显示在左侧科目下，等待解析时是「待解析」，入库后自动替换为按「第X章」拆好的章节。'
              : '还没有上传记录。上传题目与答案文件后会显示在这里，等待解析时是「待解析」，入库后是「已入库」。'}
          </div>
        )}
        {uploads.map((u) => (
          <div key={u.id} className="upload-item">
            <div className="grow">
              <div className="row row-wrap">
                <span className={`badge ${u.status === 'done' ? 'badge-green' : 'badge-amber'}`}>{u.status === 'done' ? '已入库' : '待解析'}</span>
                <span className="small muted">{formatDateTime(u.createdAt)} 上传</span>
                {u.status === 'done' && u.processedAt && <span className="small muted">· {formatDateTime(u.processedAt)} 入库</span>}
              </div>
              <div className="small mt-8">
                <span className="muted">题目：</span>
                {u.questionFileName} <span className="muted">（{formatBytes(u.questionByteSize)}）</span>
              </div>
              <div className="small">
                <span className="muted">答案：</span>
                {u.answerFileName ? (
                  <>
                    {u.answerFileName} <span className="muted">（{formatBytes(u.answerByteSize)}）</span>
                  </>
                ) : (
                  <span className="muted">未上传</span>
                )}
              </div>
            </div>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void removeUpload(u)} disabled={busyDelete === u.id}>
              {busyDelete === u.id ? '删除中…' : '删除'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
