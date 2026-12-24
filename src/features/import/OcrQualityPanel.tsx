import { useCallback, useEffect, useRef, useState } from 'react';
import { call, errorMessage } from '../../shared/api';
import type { OcrJobSnapshot, OcrPageResult } from '../../shared/contracts/domain';
import { formatDateTime } from '../../shared/format';

interface Props {
  sourceId: string;
  onPagesChanged?: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const QUALITY_LABEL: Record<string, string> = { good: '良好', fair: '一般', poor: '较差' };
const QUALITY_BADGE: Record<string, string> = { good: 'badge-green', fair: 'badge-amber', poor: 'badge-red' };

export default function OcrQualityPanel({ sourceId, onPagesChanged, onToast }: Props) {
  const [pages, setPages] = useState<OcrPageResult[]>([]);
  const [job, setJob] = useState<OcrJobSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, latest] = await Promise.all([call('list_ocr_pages', { sourceId }), call('get_latest_ocr_job', { sourceId })]);
      setPages(list);
      setJob(latest);
    } catch (e) {
      onToast(errorMessage(e), 'error');
    }
  }, [sourceId, onToast]);

  useEffect(() => {
    void load();
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [load]);

  // 轮询运行中的 OCR 任务
  useEffect(() => {
    if (!job || (job.status !== 'pending' && job.status !== 'running')) return;
    const jobId = job.id;
    const tick = async () => {
      try {
        const snap = await call('get_ocr_job', { jobId });
        setJob(snap);
        if (snap.status === 'succeeded' || snap.status === 'partial' || snap.status === 'failed' || snap.status === 'cancelled') {
          const list = await call('list_ocr_pages', { sourceId });
          setPages(list);
          onPagesChanged?.();
          if (snap.status === 'succeeded') onToast('OCR 完成，已写入逐页文本', 'success');
          else if (snap.status === 'cancelled') onToast('OCR 已取消，已完成的页已保留', 'info');
          else onToast(snap.errorMessage ?? 'OCR 未全部成功，请查看逐页质量', 'error');
          return;
        }
        timerRef.current = window.setTimeout(tick, 600);
      } catch (e) {
        onToast(errorMessage(e), 'error');
      }
    };
    timerRef.current = window.setTimeout(tick, 400);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [job, sourceId, onToast, onPagesChanged]);

  const startOcr = async (pageNumbers: number[] | null) => {
    setBusy(true);
    try {
      const snap = await call('run_ocr', { sourceId, pageNumbers, dpi: null });
      setJob(snap);
      onToast(pageNumbers ? `已开始重跑第 ${pageNumbers.join('、')} 页` : '已开始本地 OCR（离线 RapidOCR）', 'info');
    } catch (e) {
      onToast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!job) return;
    try {
      const snap = await call('cancel_ocr_job', { jobId: job.id });
      setJob(snap);
    } catch (e) {
      onToast(errorMessage(e), 'error');
    }
  };

  const running = job && (job.status === 'pending' || job.status === 'running');
  const poorPages = pages.filter((p) => p.quality === 'poor').map((p) => p.pageNumber);

  return (
    <div>
      <div className="row row-wrap mb-8">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void startOcr(null)} disabled={busy || !!running}>
          运行本地 OCR（无文本层页面）
        </button>
        {poorPages.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => void startOcr(poorPages)} disabled={busy || !!running}>
            重跑 {poorPages.length} 个低质量页
          </button>
        )}
        {running && job && (
          <button type="button" className="btn btn-sm btn-danger" onClick={() => void cancel()}>
            取消 OCR
          </button>
        )}
        <span className="small muted">离线识别，不联网、不消耗 token；质量差的页可再走视觉补跑（在「AI 解析」中勾选）</span>
      </div>

      {job && (
        <div className="row row-wrap mb-8 small">
          <span className="badge badge-gray">任务 {job.status === 'running' ? '识别中' : job.status === 'pending' ? '排队中' : job.status === 'succeeded' ? '已完成' : job.status === 'partial' ? '部分完成' : job.status === 'cancelled' ? '已取消' : '失败'}</span>
          <span className="muted">
            {job.completedPages}/{job.totalPages} 页{job.currentPage ? ` · 当前第 ${job.currentPage} 页` : ''}
          </span>
          {job.errorMessage && <span style={{ color: 'var(--danger)' }}>{job.errorMessage}</span>}
        </div>
      )}
      {job && running && (
        <div className="progress mb-8">
          <div className="progress-bar" style={{ width: `${job.totalPages ? Math.round((job.completedPages / job.totalPages) * 100) : 0}%` }} />
        </div>
      )}

      {pages.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>页码</th>
              <th>质量</th>
              <th>平均置信度</th>
              <th>字数</th>
              <th>说明</th>
              <th>更新时间</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pages.map((p) => (
              <tr key={p.pageNumber}>
                <td>p.{p.pageNumber}</td>
                <td>
                  <span className={`badge ${QUALITY_BADGE[p.quality] ?? 'badge-gray'}`}>{QUALITY_LABEL[p.quality] ?? p.quality}</span>
                </td>
                <td>{p.avgConfidence.toFixed(3)}</td>
                <td>{p.charCount}</td>
                <td className="small muted">{p.qualityReasons.join('；') || '—'}</td>
                <td className="small muted">{formatDateTime(p.updatedAt)}</td>
                <td>
                  <button type="button" className="btn btn-sm btn-ghost" disabled={!!running} onClick={() => void startOcr([p.pageNumber])}>
                    重跑本页
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pages.length === 0 && !running && <div className="small muted">尚未运行 OCR。</div>}
    </div>
  );
}
