import { useCallback, useEffect, useMemo, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useApp } from '../../app/AppContext';
import { call, errorMessage } from '../../shared/api';
import type { PreflightReport, SourceDocumentDto, SourceRole } from '../../shared/contracts/domain';
import { DOC_TYPE_LABELS, ROLE_LABELS, shortHash, warningLabel } from '../../shared/format';
import { findChapterInTree, findMaterialInTree } from '../../app/AppContext';
import ChapterRangeEditor from './ChapterRangeEditor';
import OcrQualityPanel from './OcrQualityPanel';

const ROLE_BADGE: Record<SourceRole, string> = { question: 'badge-blue', answer: 'badge-green', mixed: 'badge-amber' };
const DOC_BADGE: Record<string, string> = { text: 'badge-green', scanned: 'badge-red', mixed: 'badge-amber' };

export default function ImportPanel() {
  const { tree, materialId, reloadTree, toast, setView, setChapterId, chapterId } = useApp();
  const material = useMemo(() => findMaterialInTree(tree, materialId), [tree, materialId]);
  const chapterFound = useMemo(() => findChapterInTree(tree, chapterId), [tree, chapterId]);
  const currentChapter = chapterFound && material && chapterFound.material.id === material.id ? chapterFound.chapter : null;
  const breadcrumb = useMemo(() => {
    if (!tree || !materialId) return null;
    for (const p of tree.platforms) {
      for (const s of p.subjects) {
        if (s.materials.some((m) => m.id === materialId)) return { platform: p.name, subject: s.name };
      }
    }
    return null;
  }, [tree, materialId]);

  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [chapterSourceId, setChapterSourceId] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<string, PreflightReport>>({});
  const [importingRole, setImportingRole] = useState<SourceRole | null>(null);
  const [preflightingId, setPreflightingId] = useState<string | null>(null);
  const [showOcr, setShowOcr] = useState(false);

  const sources = material?.sources ?? [];
  const chapterSources = useMemo(() => sources.filter((s) => s.role === 'question' || s.role === 'mixed'), [sources]);

  useEffect(() => {
    // 切换资料时重置选择
    setSelectedSourceId(null);
    setChapterSourceId(null);
    setReports({});
    setShowOcr(false);
  }, [materialId]);

  useEffect(() => {
    if (sources.length === 0) return;
    if (!selectedSourceId || !sources.some((s) => s.id === selectedSourceId)) {
      setSelectedSourceId(sources[0].id);
    }
    if (!chapterSourceId || !sources.some((s) => s.id === chapterSourceId && (s.role === 'question' || s.role === 'mixed'))) {
      const first = sources.find((s) => s.role === 'question') ?? sources.find((s) => s.role === 'mixed');
      setChapterSourceId(first ? first.id : null);
    }
  }, [sources, selectedSourceId, chapterSourceId]);

  const reportOf = useCallback(
    (s: SourceDocumentDto | null | undefined): PreflightReport | null => {
      if (!s) return null;
      return reports[s.id] ?? s.preflight ?? null;
    },
    [reports],
  );

  const doPreflight = useCallback(
    async (sourceId: string, announce: boolean) => {
      setPreflightingId(sourceId);
      try {
        const r = await call('preflight_source', { sourceId });
        setReports((prev) => ({ ...prev, [sourceId]: r }));
        await reloadTree();
        if (announce) {
          if (r.warnings.length > 0) toast(`预检完成：${r.warningMessages.length} 条提示（请查看预检详情）`, 'info');
          else toast('预检完成：未发现异常', 'success');
        }
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setPreflightingId(null);
      }
    },
    [reloadTree, toast],
  );

  // 新建章节默认范围是占位 1–1：首次导入题目册/混排 PDF 后，按 PDF 总页数自动设为 1–N（仍可在切章里修改）
  const autoSyncSingleChapter = useCallback(
    async (sourceId: string, pageCount: number) => {
      if (!material || pageCount <= 0) return;
      if (material.chapters.length !== 1) return;
      const ch = material.chapters[0];
      if (!(ch.pageStart === 1 && ch.pageEnd === 1 && pageCount > 1)) return;
      try {
        await call('save_chapter_ranges', { sourceId, ranges: [{ title: ch.title, pageStart: 1, pageEnd: pageCount }] });
        await reloadTree();
        toast(`已按 PDF 页数把「${ch.title}」的范围设为第 1–${pageCount} 页，可在下方「切章」中修改`, 'info');
      } catch (e) {
        toast(`自动设置章节页码范围失败：${errorMessage(e)}`, 'error');
      }
    },
    [material, reloadTree, toast],
  );

  const doImport = async (role: SourceRole) => {
    if (!materialId) return;
    let picked: string | string[] | null = null;
    try {
      picked = (await open({ multiple: false, filters: [{ name: 'PDF 文件', extensions: ['pdf'] }] })) as string | string[] | null;
    } catch (e) {
      toast(`无法打开文件选择框：${errorMessage(e)}`, 'error');
      return;
    }
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    setImportingRole(role);
    try {
      const src = await call('import_source', { path, materialId, role });
      await reloadTree();
      setSelectedSourceId(src.id);
      if (src.role !== 'answer') setChapterSourceId(src.id);
      toast(`已导入「${src.fileName}」：${src.pageCount} 页，${DOC_TYPE_LABELS[src.documentType]}`, 'success');
      await doPreflight(src.id, true);
      if (src.role !== 'answer') await autoSyncSingleChapter(src.id, src.pageCount);
      if (src.documentType !== 'text') setShowOcr(true);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setImportingRole(null);
    }
  };

  const deleteSource = async (s: SourceDocumentDto) => {
    if (!window.confirm(`删除资料文件「${s.fileName}」？已解析题目中引用该文件的来源页也将被移除。`)) return;
    try {
      await call('delete_source', { sourceId: s.id });
      await reloadTree();
      toast('已删除资料文件', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  if (!material) {
    return (
      <div className="card">
        <div className="empty">
          <div className="empty-title">从左侧选择一个章节</div>
          <div>还没有章节？在左侧展开平台，把鼠标移到科目（如 会计）上，点右侧「＋章节」新建，例如：斯尔 → 会计 → 第一章 总论。</div>
          <div className="mt-8 small">选中章节后在这里导入题目册（必需）与答案册（可选、可后补）；导入完成后即可 AI 解析。</div>
        </div>
      </div>
    );
  }

  const selectedSource = sources.find((s) => s.id === selectedSourceId) ?? null;
  const selectedReport = reportOf(selectedSource);
  const chapterSource = sources.find((s) => s.id === chapterSourceId) ?? null;
  const chapterReport = reportOf(chapterSource);
  const chapterCount = material.chapters.length;
  const confirmedTotal = material.chapters.reduce((n, c) => n + c.confirmedCount, 0);
  const questionTotal = material.chapters.reduce((n, c) => n + c.questionCount, 0);

  return (
    <div>
      <div className="card">
        <div className="row row-wrap" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <div className="small muted">
              {breadcrumb ? `${breadcrumb.platform} / ${breadcrumb.subject}` : ''}
            </div>
            <div className="page-title" style={{ fontSize: 18 }}>
              {currentChapter ? currentChapter.title : material.name}
            </div>
            <div className="small muted mt-8">
              {sources.length} 个 PDF · 题目 {questionTotal}（已确认 {confirmedTotal}）
              {currentChapter ? ` · 本章 p.${currentChapter.pageStart}–${currentChapter.pageEnd}` : chapterCount > 0 ? ` · ${chapterCount} 个章节` : ''}
            </div>
          </div>
          <div className="row row-wrap">
            <button type="button" className="btn btn-sm" onClick={() => setView('parse')} disabled={chapterCount === 0}>
              去 AI 解析
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setView('review')} disabled={questionTotal === 0}>
              去校对台
            </button>
          </div>
        </div>

        <div className="divider" />
        <div className="card-title">
          <span>PDF 资料</span>
          <span className="row row-wrap">
            <button type="button" className="btn btn-sm btn-primary" disabled={importingRole !== null} onClick={() => void doImport('question')}>
              {importingRole === 'question' ? '导入中…' : '＋ 导入题目册（必需）'}
            </button>
            <button type="button" className="btn btn-sm" disabled={importingRole !== null} onClick={() => void doImport('answer')}>
              {importingRole === 'answer' ? '导入中…' : '＋ 导入答案册（可选）'}
            </button>
            <button type="button" className="btn btn-sm" disabled={importingRole !== null} onClick={() => void doImport('mixed')}>
              {importingRole === 'mixed' ? '导入中…' : '＋ 导入混排 PDF'}
            </button>
          </span>
        </div>

        {sources.length === 0 && (
          <div className="small muted">
            尚未导入 PDF。导入题目册后会自动预检，并按 PDF 页数把本章节范围设为第 1 页到最后一页（可在下方「切章」中修改）。文件只保存在本机数据目录，原 PDF 移动位置也不受影响。
          </div>
        )}
        {sources.map((s) => {
          const rep = reportOf(s);
          const selected = s.id === selectedSourceId;
          return (
            <div key={s.id} className={`source-item ${selected ? 'selected' : ''}`} onClick={() => setSelectedSourceId(s.id)} role="button" tabIndex={0}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="row row-wrap">
                  <span className={`badge ${ROLE_BADGE[s.role]}`}>{ROLE_LABELS[s.role]}</span>
                  <strong className="tree-label" title={s.fileName}>
                    {s.fileName}
                  </strong>
                  <span className={`badge ${DOC_BADGE[s.documentType] ?? 'badge-gray'}`}>{DOC_TYPE_LABELS[s.documentType]}</span>
                  <span className="small muted">
                    {s.pageCount} 页 · {Math.max(1, Math.round(s.byteSize / 1024))} KB · sha256 {shortHash(s.sha256)}
                  </span>
                </div>
                <div className="row row-wrap mt-8">
                  {rep && rep.warnings.length > 0 ? (
                    <span className="small" style={{ color: 'var(--warn)' }}>
                      预检提示：{rep.warningMessages.slice(0, 2).join('；')}
                      {rep.warningMessages.length > 2 ? ` 等 ${rep.warningMessages.length} 条` : ''}
                    </span>
                  ) : rep ? (
                    <span className="small" style={{ color: 'var(--success)' }}>
                      预检通过：文本页 {rep.textPages}/{rep.pageCount}，目录候选 {rep.tocCandidates.length} 个
                    </span>
                  ) : (
                    <span className="small muted">尚未预检</span>
                  )}
                </div>
              </div>
              <div className="row" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="btn btn-sm" disabled={preflightingId === s.id} onClick={() => void doPreflight(s.id, true)}>
                  {preflightingId === s.id ? '预检中…' : rep ? '重新预检' : '预检'}
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void deleteSource(s)}>
                  删除
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {selectedSource && selectedReport && (
        <div className="card">
          <div className="card-title">
            <span>预检报告 · {selectedSource.fileName}</span>
            <span className="small muted">本地抽取文本层，不花 token</span>
          </div>
          <div className="row row-wrap mb-8">
            <span className="chip">共 {selectedReport.pageCount} 页</span>
            <span className={`badge ${DOC_BADGE[selectedReport.documentType] ?? 'badge-gray'}`}>{DOC_TYPE_LABELS[selectedReport.documentType]}</span>
            <span className="chip">有文本页 {selectedReport.textPages}</span>
            <span className="chip">无文本页 {selectedReport.emptyPages}</span>
            <span className="chip">总字符 {selectedReport.totalChars}</span>
            <span className="chip">{selectedReport.encrypted ? '已加密' : '未加密'}</span>
          </div>
          {selectedReport.warningMessages.length > 0 ? (
            <div className="banner banner-warn" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
              {selectedReport.warningMessages.slice(0, 8).map((m, i) => (
                <div key={i} className="small">
                  {m}
                </div>
              ))}
              {selectedReport.warningMessages.length > 8 && <div className="small">… 还有 {selectedReport.warningMessages.length - 8} 条</div>}
              <div className="row row-wrap mt-8">
                {selectedReport.warnings.map((w) => (
                  <span key={w} className="chip chip-warn">
                    {warningLabel(w)}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="banner banner-success">文本层完整：所有页面都可直接抽取文字，AI 解析走文本路线。</div>
          )}
          {selectedReport.documentType !== 'text' && (
            <div className="banner banner-info">
              扫描版/混合版 PDF 的无文本页需要先做本地 OCR；OCR 文本会进入同一套 AI 解析流程（不另建题目模型）。在下方「OCR 识别与质量门禁」中运行。
            </div>
          )}
          {selectedReport.tocCandidates.length > 0 && (
            <div>
              <div className="small muted mb-8">目录候选（仅供参考，保存前请核对页码）</div>
              <div className="row row-wrap">
                {selectedReport.tocCandidates.slice(0, 30).map((c, i) => (
                  <span key={i} className="chip" title={`置信度 ${(c.confidence * 100).toFixed(0)}%`}>
                    {c.title} · p.{c.pageStart}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {chapterSource && (
        <div className="card">
          <div className="card-title">
            <span>切章 · 页码范围</span>
            <span className="row row-wrap">
              {chapterSources.length > 1 && (
                <select className="select input-sm" value={chapterSourceId ?? ''} onChange={(e) => setChapterSourceId(e.target.value)} aria-label="切章来源">
                  {chapterSources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fileName}
                    </option>
                  ))}
                </select>
              )}
              <span className="small muted">
                当前：{chapterSource.fileName}（{chapterSource.pageCount} 页）
              </span>
            </span>
          </div>
          {!chapterReport && (
            <div className="banner banner-warn">
              该文件尚未预检，目录候选不可用。
              <button type="button" className="btn btn-sm" disabled={preflightingId === chapterSource.id} onClick={() => void doPreflight(chapterSource.id, true)}>
                立即预检
              </button>
            </div>
          )}
          <ChapterRangeEditor
            sourceId={chapterSource.id}
            pageCount={chapterSource.pageCount}
            existing={material.chapters}
            tocCandidates={chapterReport?.tocCandidates ?? []}
            onSaved={(chapters, msg) => {
              void reloadTree();
              toast(msg, 'success');
              if (!chapterId && chapters.length > 0) setChapterId(chapters[0].id);
            }}
            onError={(msg) => toast(msg, 'error')}
          />
        </div>
      )}

      {selectedSource && (
        <div className="card">
          <div className="card-title">
            <span>OCR 识别与质量门禁 · {selectedSource.fileName}</span>
            <button type="button" className="btn btn-sm" onClick={() => setShowOcr((v) => !v)}>
              {showOcr ? '收起' : '展开'}
            </button>
          </div>
          {!showOcr ? (
            <div className="small muted">
              {selectedSource.documentType === 'text'
                ? '该 PDF 为文字版，通常无需 OCR。'
                : '该 PDF 含无文本页（扫描版/混合版），可展开运行离线 OCR；识别质量差的页会标出，并可在 AI 解析时用视觉模型补跑。'}
            </div>
          ) : (
            <OcrQualityPanel
              sourceId={selectedSource.id}
              onToast={toast}
              onPagesChanged={() => {
                void reloadTree();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
