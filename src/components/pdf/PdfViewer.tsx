import { useCallback, useEffect, useRef, useState } from 'react';
import { call, errorMessage } from '../../shared/api';

interface PdfViewerProps {
  sourceId: string;
  page: number;
  onPageChange?: (page: number) => void;
  height?: string;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * 基于 PDF.js 的原页阅读器：只渲染当前页 canvas（按需加载，不常驻整本页面），
 * 支持翻页、页码跳转、缩放与页内文本搜索。文件字节只通过 Rust `read_source_base64` 读取 data root 内已导入的 PDF。
 */
export default function PdfViewer({ sourceId, page, onPageChange, height }: PdfViewerProps) {
  const [doc, setDoc] = useState<any | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.15);
  const [currentPage, setCurrentPage] = useState(Math.max(1, page));
  const [pageInput, setPageInput] = useState(String(Math.max(1, page)));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<number[]>([]);
  const [searching, setSearching] = useState(false);
  const [renderMs, setRenderMs] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<any>(null);
  const loadTokenRef = useRef(0);

  // 1) 加载文档
  useEffect(() => {
    if (!sourceId) return;
    const token = ++loadTokenRef.current;
    let destroyed = false;
    let loadedDoc: any = null;
    setLoading(true);
    setError(null);
    setDoc(null);
    setNumPages(0);
    setHits([]);
    (async () => {
      try {
        const b64 = await call('read_source_base64', { sourceId });
        if (destroyed || token !== loadTokenRef.current) return;
        const pdfjs: any = await import('pdfjs-dist');
        const workerMod: any = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
        pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
        const bytes = base64ToBytes(b64);
        const task = pdfjs.getDocument({ data: bytes });
        loadedDoc = await task.promise;
        if (destroyed || token !== loadTokenRef.current) {
          void loadedDoc.destroy();
          return;
        }
        setDoc(loadedDoc);
        setNumPages(loadedDoc.numPages);
        setCurrentPage((p) => Math.min(Math.max(1, p), loadedDoc.numPages));
      } catch (e) {
        if (!destroyed) setError(errorMessage(e));
      } finally {
        if (!destroyed) setLoading(false);
      }
    })();
    return () => {
      destroyed = true;
      if (loadedDoc) void loadedDoc.destroy();
    };
  }, [sourceId]);

  // 2) 外部 page 变化 → 同步
  useEffect(() => {
    const target = Math.max(1, page);
    setCurrentPage((prev) => (prev === target ? prev : target));
  }, [page]);

  useEffect(() => {
    if (numPages > 0) {
      const clamped = Math.min(Math.max(1, currentPage), numPages);
      setPageInput(String(clamped));
    }
  }, [currentPage, numPages]);

  // 3) 渲染当前页（仅一个 canvas）
  useEffect(() => {
    if (!doc || !canvasRef.current) return;
    const token = loadTokenRef.current;
    let cancelled = false;
    (async () => {
      try {
        const started = performance.now();
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            /* ignore */
          }
          renderTaskRef.current = null;
        }
        const pdfPage = await doc.getPage(currentPage);
        if (cancelled || token !== loadTokenRef.current) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const viewport = pdfPage.getViewport({ scale: scale * 1.25 });
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const task = pdfPage.render({ canvasContext: ctx, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
        renderTaskRef.current = task;
        await task.promise;
        if (!cancelled) setRenderMs(Math.round(performance.now() - started));
      } catch (e: any) {
        if (e?.name !== 'RenderingCancelledException') {
          // 忽略切换页导致的取消
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, currentPage, scale]);

  const goTo = useCallback(
    (p: number) => {
      if (numPages <= 0) return;
      const clamped = Math.min(Math.max(1, Math.round(p)), numPages);
      setCurrentPage(clamped);
      onPageChange?.(clamped);
    },
    [numPages, onPageChange],
  );

  const jumpInput = () => {
    const n = parseInt(pageInput, 10);
    if (!Number.isNaN(n)) goTo(n);
    else setPageInput(String(currentPage));
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q || !doc) {
      setHits([]);
      return;
    }
    setSearching(true);
    try {
      const found: number[] = [];
      const needle = q.toLowerCase();
      for (let p = 1; p <= numPages; p++) {
        const pdfPage = await doc.getPage(p);
        const content = await pdfPage.getTextContent();
        const text = content.items.map((it: any) => it.str ?? '').join('').toLowerCase();
        if (text.includes(needle)) found.push(p);
      }
      setHits(found);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="pdf-viewer" style={{ height: height ?? '100%' }}>
      <div className="pdf-toolbar">
        <button type="button" className="btn btn-sm" onClick={() => goTo(currentPage - 1)} disabled={!doc || currentPage <= 1} title="上一页">
          ‹
        </button>
        <input
          className="input input-sm"
          style={{ width: 52, textAlign: 'center' }}
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') jumpInput();
          }}
          onBlur={jumpInput}
          aria-label="页码"
        />
        <span className="small muted">/ {numPages || '—'} 页</span>
        <button type="button" className="btn btn-sm" onClick={() => goTo(currentPage + 1)} disabled={!doc || currentPage >= numPages} title="下一页">
          ›
        </button>
        <span style={{ width: 8 }} />
        <button type="button" className="btn btn-sm" onClick={() => setScale((s) => Math.max(0.5, +(s - 0.15).toFixed(2)))} title="缩小">
          −
        </button>
        <span className="small muted" style={{ width: 42, textAlign: 'center' }}>
          {Math.round(scale * 100)}%
        </span>
        <button type="button" className="btn btn-sm" onClick={() => setScale((s) => Math.min(3, +(s + 0.15).toFixed(2)))} title="放大">
          ＋
        </button>
        <span style={{ width: 8 }} />
        <input
          className="input input-sm"
          style={{ width: 130 }}
          placeholder="页内文本搜索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runSearch();
          }}
          aria-label="PDF 文本搜索"
        />
        <button type="button" className="btn btn-sm" onClick={() => void runSearch()} disabled={!doc || searching}>
          {searching ? '搜索中…' : '搜索'}
        </button>
        {hits.length > 0 && (
          <span className="row row-wrap" style={{ gap: 4 }}>
            {hits.slice(0, 12).map((p) => (
              <button key={p} type="button" className="pdf-hit" onClick={() => goTo(p)} title={`跳到第 ${p} 页`}>
                p.{p}
              </button>
            ))}
          </span>
        )}
        {hits.length === 0 && query.trim() && !searching && <span className="small muted">未命中</span>}
        {renderMs !== null && (
          <span className="small muted" style={{ marginLeft: 'auto' }}>
            本页渲染 {renderMs}ms
          </span>
        )}
      </div>
      <div className="pdf-canvas-wrap">
        {loading && <div className="small muted" style={{ padding: 20 }}>正在加载 PDF…</div>}
        {error && <div className="banner banner-error">PDF 加载失败：{error}</div>}
        <canvas ref={canvasRef} style={{ display: doc && !error ? 'block' : 'none' }} />
      </div>
    </div>
  );
}
