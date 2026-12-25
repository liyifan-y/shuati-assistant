import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { InboxUploadDto } from '../../shared/contracts/domain';
import { formatDateTime } from '../../shared/format';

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
  label: string;
  disciplineName: string;
  platformName: string;
  subjectName: string;
  chapters: ChapterOption[];
}

export default function UploadPanel() {
  const { tree, chapterId, materialId, setChapterId, setMaterialId, reloadTree, toast, setView } = useApp();
  const [questionPath, setQuestionPath] = useState('');
  const [answerPath, setAnswerPath] = useState('');
  const [uploads, setUploads] = useState<InboxUploadDto[]>([]);
  const [loadingUploads, setLoadingUploads] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [justUploadedId, setJustUploadedId] = useState<string | null>(null);
  const [busyDelete, setBusyDelete] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  // 按「学科 / 平台 / 科目」分组出可选科目（只列出已有章节的科目），科目下挂它的章节供第二级选择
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
          if (chapters.length === 0) continue;
          out.push({
            id: s.id,
            label: `${d.name} / ${p.name} / ${s.name}`,
            disciplineName: d.name,
            platformName: p.name,
            subjectName: s.name,
            chapters,
          });
        }
      }
    }
    return out;
  }, [tree]);

  const selectedFoo = useMemo(() => {
    if (!chapterId) return null;
    for (const subject of subjectOptions) {
      const chapter = subject.chapters.find((c) => c.id === chapterId);
      if (chapter) return { subject, chapter };
    }
    return null;
  }, [subjectOptions, chapterId]);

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
    void loadUploads(chapterId);
  }, [chapterId, loadUploads]);

  // 有「待解析」上传时后台每 5 秒刷新一次，助手处理完（状态变已入库）无需手动刷新页面
  useEffect(() => {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (!chapterId || !uploads.some((u) => u.status === 'pending')) return;
    pollRef.current = window.setInterval(() => {
      void (async () => {
        try {
          const raw = await call('list_inbox_uploads', { chapterId });
          const list = Array.isArray(raw) ? raw : [];
          const stillPending = list.some((u) => u.status === 'pending');
          setUploads(list);
          if (!stillPending) {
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
  }, [chapterId, uploads, reloadTree, toast]);

  const pickPdf = async (kind: 'question' | 'answer') => {
    let picked: string | string[] | null = null;
    try {
      picked = (await open({ multiple: false, filters: [{ name: 'PDF 文件', extensions: ['pdf'] }] })) as string | string[] | null;
    } catch (e) {
      toast(`无法打开文件选择框：${errorMessage(e)}`, 'error');
      return;
    }
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    if (kind === 'question') setQuestionPath(path);
    else setAnswerPath(path);
  };

  /** 第一级：选择科目（学科 / 平台 / 科目），自动落到该科目第一章（或保留当前章节） */
  const pickSubject = (subjectId: string) => {
    const so = subjectOptions.find((x) => x.id === subjectId);
    if (!so) {
      setChapterId(null);
      setMaterialId(null);
      return;
    }
    const keep = so.chapters.find((c) => c.id === chapterId) ?? so.chapters[0];
    setChapterId(keep.id);
    if (materialId !== keep.materialId) setMaterialId(keep.materialId);
  };

  /** 第二级：在所选科目下选择章节 */
  const pickChapter = (chapterIdValue: string) => {
    const ch = selectedFoo?.subject.chapters.find((c) => c.id === chapterIdValue);
    if (!ch) {
      setChapterId(null);
      return;
    }
    setChapterId(ch.id);
    if (materialId !== ch.materialId) setMaterialId(ch.materialId);
  };

  const submit = async () => {
    if (!selectedFoo) {
      toast('请先选择目标科目与章节', 'error');
      return;
    }
    if (!questionPath.trim()) {
      toast('请先选择题目 PDF', 'error');
      return;
    }
    if (!answerPath.trim()) {
      toast('请先选择答案 PDF', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const dto = await call('submit_inbox_upload', {
        chapterId: selectedFoo.chapter.id,
        questionPath: questionPath.trim(),
        answerPath: answerPath.trim(),
      });
      setJustUploadedId(dto.id);
      setQuestionPath('');
      setAnswerPath('');
      await loadUploads(selectedFoo.chapter.id);
      toast('已上传到收件箱，等待助手解析入库', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const removeUpload = async (u: InboxUploadDto) => {
    const tip = u.status === 'pending' ? '删除这条上传记录及收件箱里的 PDF？（不影响已入库题目）' : '删除这条上传记录（不影响已入库题目，收件箱原件将清理）？';
    if (!window.confirm(tip)) return;
    setBusyDelete(u.id);
    try {
      await call('delete_inbox_upload', { id: u.id });
      await loadUploads(chapterId);
      toast('已删除上传记录', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusyDelete(null);
    }
  };

  const refreshAll = async () => {
    await Promise.all([reloadTree(), loadUploads(chapterId)]);
    toast('已刷新', 'info');
  };

  const canSubmit = !!selectedFoo && questionPath.trim().length > 0 && answerPath.trim().length > 0 && !submitting;

  if (subjectOptions.length === 0) {
    return (
      <div className="card">
        <div className="empty">
          <div className="empty-title">还没有章节</div>
          <div>先在左侧按 学科 → 平台 → 科目 → 章节 建好目录：点右上角「＋ 学科」，再在学科行点「＋平台」、平台行点「＋科目」、科目行点「＋章节」。</div>
          <div className="small muted mt-8">例如：注册会计师 → 斯尔 → 会计 → 第一章 总论。建好章节后，在这里按「科目 → 章节」两级选择并上传题目 PDF 与答案 PDF。</div>
        </div>
      </div>
    );
  }

  return (
    <div className="upload-panel">
      <div className="card">
        <div className="row row-wrap" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            {selectedFoo ? (
              <>
                <div className="small muted">
                  {selectedFoo.subject.disciplineName} / {selectedFoo.subject.platformName} / {selectedFoo.subject.subjectName}
                </div>
                <div className="page-title" style={{ fontSize: 20, marginTop: 2 }}>
                  {selectedFoo.chapter.title}
                </div>
                <div className="small muted mt-8">
                  {selectedFoo.chapter.questionCount > 0
                    ? `已有 ${selectedFoo.chapter.questionCount} 题（已确认 ${selectedFoo.chapter.confirmedCount}）· 页码 p.${selectedFoo.chapter.pageStart}–${selectedFoo.chapter.pageEnd}`
                    : '本章还没有题目：上传题目与答案 PDF 后，告诉助手解析入库。'}
                </div>
              </>
            ) : (
              <>
                <div className="page-title" style={{ fontSize: 20 }}>
                  选择科目与章节并上传 PDF
                </div>
                <div className="small muted mt-8">从左侧目录点选一个章节，或在下方依次选择「目标科目」和「目标章节」。</div>
              </>
            )}
          </div>
          <div className="row">
            {selectedFoo && selectedFoo.chapter.questionCount > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setView('editor')} title="去改题：编辑答案与解析">
                去改题
              </button>
            )}
            {selectedFoo && selectedFoo.chapter.questionCount > 0 && (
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
            <select className="select" value={selectedFoo?.subject.id ?? ''} onChange={(e) => pickSubject(e.target.value)} aria-label="目标科目">
              <option value="">请选择科目…</option>
              {subjectOptions.map((so) => (
                <option key={so.id} value={so.id}>
                  {so.label}（{so.chapters.length} 章）
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">② 目标章节（解析到哪一章）</span>
            <select
              className="select"
              value={selectedFoo?.chapter.id ?? ''}
              disabled={!selectedFoo}
              onChange={(e) => pickChapter(e.target.value)}
              aria-label="目标章节"
            >
              <option value="">{selectedFoo ? '请选择章节…' : '请先选择科目'}</option>
              {selectedFoo?.subject.chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}（{c.questionCount} 题）
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="upload-file-row">
          <div className="grow">
            <div className="field-label">题目 PDF（必需）</div>
            <div className={`upload-file-name ${questionPath ? '' : 'muted'}`} title={questionPath || undefined}>
              {questionPath ? baseName(questionPath) : '尚未选择题目册 PDF'}
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void pickPdf('question')} disabled={submitting}>
            选择题目的 PDF
          </button>
          {questionPath && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setQuestionPath('')} disabled={submitting}>
              清除
            </button>
          )}
        </div>

        <div className="upload-file-row">
          <div className="grow">
            <div className="field-label">答案 PDF（必需）</div>
            <div className={`upload-file-name ${answerPath ? '' : 'muted'}`} title={answerPath || undefined}>
              {answerPath ? baseName(answerPath) : '尚未选择答案册 PDF（含答案与解析）'}
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void pickPdf('answer')} disabled={submitting}>
            选择答案的 PDF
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
          <span className="small muted">
            {!selectedFoo
              ? '请先选择目标科目与章节'
              : !questionPath || !answerPath
                ? '选好题目 PDF 和答案 PDF 后即可上传'
                : `将上传到：${selectedFoo.subject.disciplineName} / ${selectedFoo.subject.platformName} / ${selectedFoo.subject.subjectName} / ${selectedFoo.chapter.title}`}
          </span>
        </div>

        <div className="banner banner-info mt-12 upload-hint">
          <div>
            <strong>怎么入库：</strong>① 选科目 → ② 选章节 → ③ 选题目、答案 PDF → ④ 点「上传到收件箱」 → ⑤ 对助手说「把收件箱里的资料解析入库」。
            <br />
            助手解析完成后，这里的状态会变成「已入库」，左侧题目数自动更新；可以整本上传，也可以一章一个文件，助手会按章节标题里的「第X章」对应。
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
          <span>本章上传记录</span>
          <span className="small muted">{uploads.length > 0 ? `${uploads.length} 条` : ''}</span>
        </div>
        {!selectedFoo && <div className="small muted">选择科目与章节后查看该章的上传记录。</div>}
        {selectedFoo && loadingUploads && uploads.length === 0 && <div className="small muted">加载中…</div>}
        {selectedFoo && !loadingUploads && uploads.length === 0 && (
          <div className="small muted">还没有上传记录。上传题目与答案 PDF 后会显示在这里，等待解析时是「待解析」，入库后是「已入库」。</div>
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
