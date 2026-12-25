import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { allMaterials, useApp } from '../../app/AppContext';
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

  const chapterOptions = useMemo(() => {
    const out: { id: string; materialId: string; label: string; title: string; platformName: string; subjectName: string; questionCount: number; confirmedCount: number; pageStart: number; pageEnd: number }[] = [];
    for (const { platformName, subjectName, material } of allMaterials(tree)) {
      for (const c of material.chapters) {
        out.push({
          id: c.id,
          materialId: c.materialId,
          label: `${platformName} / ${subjectName} / ${c.title}`,
          title: c.title,
          platformName,
          subjectName,
          questionCount: c.questionCount,
          confirmedCount: c.confirmedCount,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
        });
      }
    }
    return out;
  }, [tree]);

  const selected = useMemo(() => chapterOptions.find((c) => c.id === chapterId) ?? null, [chapterOptions, chapterId]);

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

  const submit = async () => {
    if (!selected) {
      toast('请先选择要解析到哪个章节', 'error');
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
        chapterId: selected.id,
        questionPath: questionPath.trim(),
        answerPath: answerPath.trim(),
      });
      setJustUploadedId(dto.id);
      setQuestionPath('');
      setAnswerPath('');
      await loadUploads(selected.id);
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

  const canSubmit = !!selected && questionPath.trim().length > 0 && answerPath.trim().length > 0 && !submitting;

  if (chapterOptions.length === 0) {
    return (
      <div className="card">
        <div className="empty">
          <div className="empty-title">还没有章节</div>
          <div>先在左侧展开平台，把鼠标移到科目上，点右侧「＋章节」新建章节（例如：斯尔 → 会计 → 第一章 总论）。</div>
          <div className="small muted mt-8">创建章节后，在这里选择该章的题目 PDF 与答案 PDF 上传；告诉助手解析入库后即可刷题。</div>
        </div>
      </div>
    );
  }

  return (
    <div className="upload-panel">
      <div className="card">
        <div className="row row-wrap" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            {selected ? (
              <>
                <div className="small muted">
                  {selected.platformName} / {selected.subjectName}
                </div>
                <div className="page-title" style={{ fontSize: 20, marginTop: 2 }}>
                  {selected.title}
                </div>
                <div className="small muted mt-8">
                  {selected.questionCount > 0
                    ? `已有 ${selected.questionCount} 题（已确认 ${selected.confirmedCount}）· 页码 p.${selected.pageStart}–${selected.pageEnd}`
                    : '本章还没有题目：上传题目与答案 PDF 后，告诉助手解析入库。'}
                </div>
              </>
            ) : (
              <>
                <div className="page-title" style={{ fontSize: 20 }}>
                  选择章节并上传 PDF
                </div>
                <div className="small muted mt-8">从左侧目录点选一个章节，或在下方「目标章节」中选择。</div>
              </>
            )}
          </div>
          <div className="row">
            {selected && selected.questionCount > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setView('editor')} title="去改题：编辑答案与解析">
                去改题
              </button>
            )}
            {selected && selected.questionCount > 0 && (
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

        <label className="field mb-12">
          <span className="field-label">目标章节（解析到哪一章）</span>
          <select
            className="select"
            value={selected?.id ?? ''}
            onChange={(e) => {
              const opt = chapterOptions.find((c) => c.id === e.target.value);
              if (opt) {
                setChapterId(opt.id);
                if (materialId !== opt.materialId) setMaterialId(opt.materialId);
              } else {
                setChapterId(null);
                setMaterialId(null);
              }
            }}
            aria-label="目标章节"
          >
            <option value="">请选择章节…</option>
            {chapterOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}（{c.questionCount} 题）
              </option>
            ))}
          </select>
        </label>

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
            {!selected
              ? '请先选择目标章节'
              : !questionPath || !answerPath
                ? '选好题目 PDF 和答案 PDF 后即可上传'
                : `将上传到：${selected.platformName} / ${selected.subjectName} / ${selected.title}`}
          </span>
        </div>

        <div className="banner banner-info mt-12 upload-hint">
          <div>
            <strong>怎么入库：</strong>① 选章节 → ② 选题目、答案 PDF → ③ 点「上传到收件箱」 → ④ 对助手说「把收件箱里的资料解析入库」。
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
        {!selected && <div className="small muted">选择章节后查看该章的上传记录。</div>}
        {selected && loadingUploads && uploads.length === 0 && <div className="small muted">加载中…</div>}
        {selected && !loadingUploads && uploads.length === 0 && (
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
