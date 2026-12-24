import { useEffect, useRef, useState } from 'react';
import { call, errorMessage } from '../../shared/api';
import type { ChapterDto, TocCandidate } from '../../shared/contracts/domain';

interface Props {
  sourceId: string;
  pageCount: number;
  existing: ChapterDto[];
  tocCandidates: TocCandidate[];
  onSaved: (chapters: ChapterDto[], message: string) => void;
  onError: (message: string) => void;
}

interface Row {
  title: string;
  pageStart: string;
  pageEnd: string;
}

function fromChapters(list: ChapterDto[]): Row[] {
  return list.map((c) => ({ title: c.title, pageStart: String(c.pageStart), pageEnd: String(c.pageEnd) }));
}

export default function ChapterRangeEditor({ sourceId, pageCount, existing, tocCandidates, onSaved, onError }: Props) {
  const [rows, setRows] = useState<Row[]>(() => fromChapters(existing));
  const [saving, setSaving] = useState(false);
  const lastSourceRef = useRef<string>('');

  useEffect(() => {
    if (lastSourceRef.current !== sourceId) {
      lastSourceRef.current = sourceId;
      setRows(fromChapters(existing));
      return;
    }
    // 保存后 existing 更新 → 同步为后端返回结果
    setRows((prev) => {
      const a = JSON.stringify(prev);
      const b = JSON.stringify(fromChapters(existing));
      return a === b ? prev : fromChapters(existing);
    });
  }, [sourceId, existing]);

  const update = (idx: number, patch: Partial<Row>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const addRow = () => {
    const last = rows[rows.length - 1];
    const nextStart = last ? Math.min(pageCount, Math.max(1, parseInt(last.pageEnd, 10) || 0)) : 1;
    setRows((prev) => [...prev, { title: `第${prev.length + 1}章`, pageStart: String(last ? nextStart : 1), pageEnd: String(pageCount || nextStart) }]);
  };

  const removeRow = (idx: number) => setRows((prev) => prev.filter((_, i) => i !== idx));

  const fillFromToc = () => {
    const cands = [...tocCandidates].sort((a, b) => a.pageStart - b.pageStart);
    if (cands.length === 0) {
      onError('未识别到目录候选，请手动填写章节标题与页码');
      return;
    }
    const next: Row[] = [];
    for (let i = 0; i < cands.length; i++) {
      const c = cands[i];
      const nextStart = i + 1 < cands.length ? cands[i + 1].pageStart : pageCount + 1;
      const pageEnd = Math.max(c.pageStart, Math.min(pageCount, nextStart - 1));
      next.push({ title: c.title, pageStart: String(c.pageStart), pageEnd: String(pageEnd) });
    }
    setRows(next);
  };

  const save = async () => {
    if (rows.length === 0) {
      onError('至少需要一个章节');
      return;
    }
    const ranges: { title: string; pageStart: number; pageEnd: number }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const title = r.title.trim();
      const ps = parseInt(r.pageStart, 10);
      const pe = parseInt(r.pageEnd, 10);
      if (!title) return onError(`第 ${i + 1} 行缺少章节标题`);
      if (!Number.isInteger(ps) || !Number.isInteger(pe) || ps < 1) return onError(`「${title}」页码必须是 ≥1 的整数`);
      if (pe < ps) return onError(`「${title}」结束页不能小于起始页`);
      if (pageCount > 0 && pe > pageCount) return onError(`「${title}」结束页 ${pe} 超出 PDF 总页数 ${pageCount}`);
      ranges.push({ title, pageStart: ps, pageEnd: pe });
    }
    setSaving(true);
    try {
      const chapters = await call('save_chapter_ranges', { sourceId, ranges });
      onSaved(chapters, `已保存 ${chapters.length} 个章节`);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="row row-wrap mb-8">
        <button type="button" className="btn btn-sm" onClick={fillFromToc} disabled={saving}>
          从目录候选填充
        </button>
        <button type="button" className="btn btn-sm" onClick={addRow} disabled={saving}>
          ＋ 添加章节
        </button>
        <span className="small muted">PDF 共 {pageCount} 页；页码从 1 开始，章节顺序即刷题顺序</span>
      </div>
      {rows.length === 0 && <div className="small muted mb-8">还没有章节：点击「从目录候选填充」或手动添加章节标题与页码范围。</div>}
      {rows.map((r, idx) => (
        <div className="range-row" key={idx}>
          <span className="small muted">{idx + 1}</span>
          <input
            className="input input-sm"
            placeholder="章节标题，如 第一章 会计概述"
            value={r.title}
            onChange={(e) => update(idx, { title: e.target.value })}
            aria-label={`第 ${idx + 1} 章标题`}
          />
          <input
            className="input input-sm"
            type="number"
            min={1}
            value={r.pageStart}
            onChange={(e) => update(idx, { pageStart: e.target.value })}
            aria-label={`第 ${idx + 1} 章起始页`}
          />
          <input
            className="input input-sm"
            type="number"
            min={1}
            value={r.pageEnd}
            onChange={(e) => update(idx, { pageEnd: e.target.value })}
            aria-label={`第 ${idx + 1} 章结束页`}
          />
          <button type="button" className="icon-btn" title="删除该行" onClick={() => removeRow(idx)}>
            ✕
          </button>
        </div>
      ))}
      {rows.length > 0 && (
        <div className="row mt-12">
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            {saving ? '保存中…' : '保存章节范围'}
          </button>
          <button type="button" className="btn" onClick={() => setRows(fromChapters(existing))} disabled={saving}>
            还原为已保存
          </button>
          <span className="small muted">已有题目或解析任务的章节不会被静默删除</span>
        </div>
      )}
    </div>
  );
}
