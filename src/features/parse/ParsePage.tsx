import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../app/AppContext';
import Modal from '../../components/Modal';
import { call, errorMessage } from '../../shared/api';
import type { JobSnapshot, ParseBlockDto, ParseJobOptions, ParsePlan, ProviderConfig, ThinkingMode } from '../../shared/contracts/domain';
import { JOB_STATUS_LABELS, formatDateTime, formatYuan } from '../../shared/format';

const BLOCK_BADGE: Record<string, string> = {
  pending: 'badge-gray',
  running: 'badge-blue',
  succeeded: 'badge-green',
  failed: 'badge-red',
  cancelled: 'badge-gray',
};
const BLOCK_LABEL: Record<string, string> = { pending: '排队中', running: '解析中', succeeded: '成功', failed: '失败', cancelled: '已取消' };
const JOB_BADGE: Record<string, string> = {
  pending: 'badge-blue',
  running: 'badge-blue',
  succeeded: 'badge-green',
  partial: 'badge-amber',
  failed: 'badge-red',
  cancelled: 'badge-gray',
};

export default function ParsePage() {
  const { chapterId, findChapter, setView, toast, reloadTree } = useApp();
  const found = findChapter(chapterId);
  const [options, setOptions] = useState<ParseJobOptions | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [plan, setPlan] = useState<ParsePlan | null>(null);
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [blocks, setBlocks] = useState<ParseBlockDto[]>([]);
  const [history, setHistory] = useState<JobSnapshot[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [rawView, setRawView] = useState<ParseBlockDto | null>(null);
  const pollRef = useRef<number | null>(null);
  const announcedJobRef = useRef<string | null>(null);

  const loadBlocks = useCallback(async (jobId: string) => {
    try {
      const list = await call('list_parse_blocks', { jobId });
      setBlocks(list);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [toast]);

  // 进入页面/切换章节：加载默认参数、provider 列表与历史任务
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [defaults, settings] = await Promise.all([call('get_parse_defaults'), call('get_settings')]);
        if (cancelled) return;
        setProviders(settings.providers);
        setOptions((prev) => prev ?? defaults);
        if (chapterId) {
          const jobs = await call('list_parse_jobs', { chapterId });
          if (cancelled) return;
          setHistory(jobs);
          const latest = jobs[0] ?? null;
          setJob((prev) => (prev && prev.chapterId === chapterId && prev.id !== latest?.id ? prev : latest));
          if (latest) await loadBlocks(latest.id);
          else setBlocks([]);
        } else {
          setHistory([]);
          setJob(null);
          setBlocks([]);
        }
      } catch (e) {
        if (!cancelled) toast(errorMessage(e), 'error');
      }
    })();
    setPlan(null);
    announcedJobRef.current = null;
    return () => {
      cancelled = true;
      if (pollRef.current) window.clearTimeout(pollRef.current);
    };
  }, [chapterId, loadBlocks, toast]);

  const isActive = !!job && (job.status === 'pending' || job.status === 'running');

  // 轮询运行中的任务
  useEffect(() => {
    if (!job || !isActive) return;
    const jobId = job.id;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        const [snap, list] = await Promise.all([call('get_parse_job', { jobId }), call('list_parse_blocks', { jobId })]);
        if (stopped) return;
        setJob(snap);
        setBlocks(list);
        if (snap.status === 'pending' || snap.status === 'running') {
          pollRef.current = window.setTimeout(tick, 650);
        } else {
          if (announcedJobRef.current !== snap.id) {
            announcedJobRef.current = snap.id;
            if (snap.status === 'succeeded') toast('解析完成，可前往校对台检查并确认入库', 'success');
            else if (snap.status === 'cancelled') toast('解析已取消，已成功的块已保留，可随时继续', 'info');
            else if (snap.status === 'partial') toast('部分块失败：可对失败块点「重试」，成功块不会重复计费', 'info');
            else toast(snap.errorMessage ?? '解析失败', 'error');
          }
          void reloadTree();
        }
      } catch (e) {
        if (!stopped) toast(errorMessage(e), 'error');
      }
    };
    pollRef.current = window.setTimeout(tick, 300);
    return () => {
      stopped = true;
      if (pollRef.current) window.clearTimeout(pollRef.current);
    };
  }, [job, isActive, toast, reloadTree]);

  const selectedProvider = useMemo(() => providers.find((p) => p.provider === options?.provider), [providers, options?.provider]);

  const refreshPlan = useCallback(async (): Promise<ParsePlan | null> => {
    if (!chapterId || !options) return null;
    setPlanning(true);
    try {
      const p = await call('plan_parse', { chapterId, options });
      setPlan(p);
      return p;
    } catch (e) {
      toast(errorMessage(e), 'error');
      return null;
    } finally {
      setPlanning(false);
    }
  }, [chapterId, options, toast]);

  const patch = (p: Partial<ParseJobOptions>) => {
    setOptions((prev) => (prev ? { ...prev, ...p } : prev));
    setPlan(null);
  };

  const changeProvider = (provider: string) => {
    const cfg = providers.find((p) => p.provider === provider);
    patch({ provider, model: cfg?.model ?? '', baseUrl: cfg?.baseUrl || null });
  };

  const openConfirm = async () => {
    if (!options) return;
    const p = plan ?? (await refreshPlan());
    if (p) setConfirmOpen(true);
  };

  const confirmStart = async () => {
    if (!chapterId || !options) return;
    setStarting(true);
    try {
      const snap = await call('start_parse', { chapterId, options });
      setJob(snap);
      setConfirmOpen(false);
      announcedJobRef.current = null;
      await loadBlocks(snap.id);
      const jobs = await call('list_parse_jobs', { chapterId });
      setHistory(jobs);
      toast(snap.completedBlocks > 0 && snap.status === 'pending' ? '已继续未完成的解析任务' : '解析任务已启动', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setStarting(false);
    }
  };

  const cancelJob = async () => {
    if (!job) return;
    try {
      const snap = await call('cancel_parse_job', { jobId: job.id });
      setJob(snap);
      setPlan(null);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const retryBlock = async (blockId: string) => {
    try {
      const snap = await call('retry_parse_block', { blockId });
      setJob(snap);
      announcedJobRef.current = null;
      toast('已重新排队该块（成功块不会重复请求）', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };

  const viewJob = async (j: JobSnapshot) => {
    setJob(j);
    await loadBlocks(j.id);
  };

  if (!found || !chapterId) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="page-title">AI 解析</div>
            <div className="page-sub">按章分块拆题；缓存命中不重复计费，失败块可重试，可随时取消与恢复。</div>
          </div>
        </div>
        <div className="empty">
          <div className="empty-title">请先选择要解析的章节</div>
          <div>到「题库」中选中一个章节（或先在资料详情里导入 PDF 并切章），再回到这里开始 AI 解析。</div>
          <button type="button" className="btn btn-primary mt-12" onClick={() => setView('catalog')}>
            去题库选择章节
          </button>
        </div>
      </div>
    );
  }

  const { chapter, material } = found;
  const progressPct = job && job.totalBlocks > 0 ? Math.round(((job.completedBlocks + job.failedBlocks) / job.totalBlocks) * 100) : 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">AI 解析 · {chapter.title}</div>
          <div className="page-sub">
            {material.name} · 题目册 p.{chapter.pageStart}–{chapter.pageEnd} · 已有题目 {chapter.questionCount}（已确认 {chapter.confirmedCount} / 标疑 {chapter.flaggedCount}）
          </div>
        </div>
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => setView('review')} disabled={chapter.questionCount === 0}>
            去校对台（{chapter.questionCount}）
          </button>
        </div>
      </div>

      {chapter.confirmedCount > 0 && (
        <div className="banner banner-info">
          本章已有 {chapter.confirmedCount} 道已确认题：重新解析不会覆盖它们，同题号的新结果会保存为「候选版本」，由你在校对台对比后选用。
        </div>
      )}

      <div className="card">
        <div className="card-title">
          <span>解析参数</span>
          <button type="button" className="btn btn-sm" onClick={() => void (async () => { try { const d = await call('get_parse_defaults'); setOptions(d); setPlan(null); } catch (e) { toast(errorMessage(e), 'error'); } })()}>
            用系统默认
          </button>
        </div>
        {!options ? (
          <div className="small muted">加载中…</div>
        ) : (
          <>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">模型服务（Provider）</span>
                <select className="select" value={options.provider} onChange={(e) => changeProvider(e.target.value)} aria-label="Provider">
                  {providers.map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label} {p.apiKeyConfigured ? '' : '（未配置 Key）'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">模型名</span>
                <input className="input" value={options.model} onChange={(e) => patch({ model: e.target.value })} aria-label="模型名" />
              </label>
              <label className="field">
                <span className="field-label">Base URL</span>
                <input className="input mono" value={options.baseUrl ?? ''} onChange={(e) => patch({ baseUrl: e.target.value || null })} aria-label="Base URL" />
              </label>
              <label className="field">
                <span className="field-label">思考模式（批量默认关闭）</span>
                <select className="select" value={options.thinking} onChange={(e) => patch({ thinking: e.target.value as ThinkingMode })} aria-label="思考模式">
                  <option value="disabled">关闭（推荐，快约 20 倍）</option>
                  <option value="enabled">开启（慢，仅难题）</option>
                  <option value="auto">由服务默认</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">温度（0~2，建议 ≤0.2）</span>
                <input className="input" type="number" step="0.05" min={0} max={2} value={options.temperature} onChange={(e) => patch({ temperature: Number(e.target.value) })} aria-label="温度" />
              </label>
              <label className="field">
                <span className="field-label">超时（秒）</span>
                <input className="input" type="number" min={5} max={600} value={options.timeoutSecs} onChange={(e) => patch({ timeoutSecs: Number(e.target.value) })} aria-label="超时秒数" />
              </label>
              <label className="field">
                <span className="field-label">块间重叠页数</span>
                <select className="select" value={options.overlapPages} onChange={(e) => patch({ overlapPages: Number(e.target.value) })} aria-label="块间重叠页数">
                  <option value={1}>1 页（默认）</option>
                  <option value={2}>2 页</option>
                  <option value={0}>不重叠</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">自动重试次数（失败后等待手动重试）</span>
                <input className="input" type="number" min={0} max={5} value={options.maxRetries} onChange={(e) => patch({ maxRetries: Number(e.target.value) })} aria-label="重试次数" />
              </label>
            </div>
            <div className="row row-wrap mt-12">
              <label className="checkbox">
                <input type="checkbox" checked={options.reparse} onChange={(e) => patch({ reparse: e.target.checked })} />
                重新解析本章（不使用块缓存，结果作为候选版本，不覆盖已确认题）
              </label>
              <label className="checkbox" title="需要把无文本页渲染成页面图发给视觉模型；会显著增加费用，发送前仍会在确认框列出">
                <input type="checkbox" checked={options.allowVision} onChange={(e) => patch({ allowVision: e.target.checked })} />
                无文本页用视觉模型补跑（逐页发送页面图，需再次确认）
              </label>
            </div>
            {selectedProvider && !selectedProvider.apiKeyConfigured && options.provider !== 'mock' && (
              <div className="banner banner-warn mt-12">
                尚未配置「{selectedProvider.label}」的 API Key。
                <button type="button" className="btn btn-sm" onClick={() => setView('settings')}>
                  去设置填写
                </button>
              </div>
            )}
            <div className="row row-wrap mt-12">
              <button type="button" className="btn" onClick={() => void refreshPlan()} disabled={planning}>
                {planning ? '计算中…' : '生成解析计划'}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void openConfirm()} disabled={planning || starting || isActive}>
                开始解析…
              </button>
              {isActive && (
                <button type="button" className="btn btn-danger" onClick={() => void cancelJob()}>
                  取消任务
                </button>
              )}
              <span className="small muted">解析前会弹出确认框，说明将发送的章节、页范围与文本/页面图；确认前不会发出任何请求。</span>
            </div>
          </>
        )}
      </div>

      {plan && (
        <div className="card">
          <div className="card-title">
            <span>解析计划预览</span>
            <span className="small muted">{plan.priceNote}</span>
          </div>
          <div className="row row-wrap mb-8">
            <span className="chip">共 {plan.blocks.length} 块</span>
            <span className="chip">总字数 {plan.totalChars}</span>
            <span className="chip">缓存命中 {plan.cachedBlocks} 块（不重复请求）</span>
            <span className="chip">预计 prompt {plan.estimatedPromptTokens} tokens</span>
            <span className="chip">预计费用 {formatYuan(plan.estimatedCostYuan)}</span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>块</th>
                <th>页码范围</th>
                <th>字数</th>
                <th>缓存</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {plan.blocks.map((b) => (
                <tr key={b.blockIndex}>
                  <td>#{b.blockIndex + 1}</td>
                  <td>
                    p.{b.pageStart}–{b.pageEnd}
                  </td>
                  <td>{b.charCount}</td>
                  <td>{b.cached ? <span className="badge badge-green">命中</span> : <span className="badge badge-gray">需请求</span>}</td>
                  <td>
                    {b.needsOcr ? (
                      <span className="badge badge-amber">含无文本页{b.allowVision ? '（将发送页面图）' : '（需 OCR 或勾选视觉补跑）'}</span>
                    ) : (
                      <span className="small muted">文本块</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {job && (
        <div className="card">
          <div className="card-title">
            <span>
              解析任务 <span className={`badge ${JOB_BADGE[job.status] ?? 'badge-gray'}`}>{JOB_STATUS_LABELS[job.status] ?? job.status}</span>
            </span>
            <span className="small muted">
              {formatDateTime(job.createdAt)} 创建{job.finishedAt ? ` · ${formatDateTime(job.finishedAt)} 结束` : ''}
            </span>
          </div>
          <div className="progress mb-12">
            <div className={`progress-bar ${job.status === 'succeeded' ? 'success' : job.status === 'failed' ? 'danger' : job.status === 'partial' ? 'warn' : ''}`} style={{ width: `${progressPct}%` }} />
          </div>
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-value">
                {job.completedBlocks}/{job.totalBlocks}
              </div>
              <div className="stat-label">成功块 / 总块数（失败 {job.failedBlocks}）</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{job.suspiciousCount}</div>
              <div className="stat-label">可疑题（带 warning）</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{job.promptTokens + job.completionTokens}</div>
              <div className="stat-label">tokens（入 {job.promptTokens} / 出 {job.completionTokens}）</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{formatYuan(job.estimatedCostYuan)}</div>
              <div className="stat-label">估算费用（按设置单价，非账单）</div>
            </div>
          </div>
          {job.errorMessage && <div className="banner banner-error mt-12">{job.errorMessage}</div>}
          {job.resumable && !isActive && (
            <div className="banner banner-info mt-12">
              该任务尚未完成，可恢复：保持参数一致再点「开始解析…」，将只处理未成功的块。
            </div>
          )}
          <div className="row row-wrap mt-12">
            {isActive && (
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void cancelJob()}>
                取消任务
              </button>
            )}
            {!isActive && job.resumable && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void openConfirm()} disabled={planning}>
                继续解析…
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setView('review')} disabled={chapter.questionCount === 0 && job.completedBlocks === 0}>
              去校对台
            </button>
          </div>

          {blocks.length > 0 && (
            <table className="table mt-12">
              <thead>
                <tr>
                  <th>块</th>
                  <th>页码范围</th>
                  <th>状态</th>
                  <th>尝试</th>
                  <th>缓存</th>
                  <th>题目</th>
                  <th>可疑</th>
                  <th>tokens</th>
                  <th>错误 / 操作</th>
                </tr>
              </thead>
              <tbody>
                {blocks.map((b) => (
                  <tr key={b.id}>
                    <td>#{b.blockIndex + 1}</td>
                    <td>
                      p.{b.pageStart}–{b.pageEnd}
                    </td>
                    <td>
                      <span className={`badge ${BLOCK_BADGE[b.status] ?? 'badge-gray'}`}>{BLOCK_LABEL[b.status] ?? b.status}</span>
                    </td>
                    <td>{b.attemptCount}</td>
                    <td>{b.cacheHit ? '命中' : '—'}</td>
                    <td>{b.questionCount}</td>
                    <td>{b.suspiciousCount}</td>
                    <td>{b.promptTokens + b.completionTokens}</td>
                    <td>
                      {b.errorMessage && (
                        <div className="small" style={{ color: 'var(--danger)' }}>
                          <strong>{b.errorCode}</strong>：{b.errorMessage}
                        </div>
                      )}
                      <div className="row">
                        {b.status === 'failed' && !isActive && (
                          <button type="button" className="btn btn-sm" onClick={() => void retryBlock(b.id)}>
                            重试该块
                          </button>
                        )}
                        {b.rawResponse && (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRawView(b)}>
                            原始返回
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {history.length > 1 && (
        <div className="card">
          <div className="card-title">历史任务</div>
          <table className="table">
            <thead>
              <tr>
                <th>创建时间</th>
                <th>状态</th>
                <th>块（成功/失败/总）</th>
                <th>tokens</th>
                <th>估算费用</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{formatDateTime(h.createdAt)}</td>
                  <td>
                    <span className={`badge ${JOB_BADGE[h.status] ?? 'badge-gray'}`}>{JOB_STATUS_LABELS[h.status] ?? h.status}</span>
                  </td>
                  <td>
                    {h.completedBlocks}/{h.failedBlocks}/{h.totalBlocks}
                  </td>
                  <td>{h.promptTokens + h.completionTokens}</td>
                  <td>{formatYuan(h.estimatedCostYuan)}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => void viewJob(h)}>
                      查看
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirmOpen && options && plan && (
        <Modal
          title="确认把以下内容发送给模型"
          onClose={() => setConfirmOpen(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirmOpen(false)} disabled={starting}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void confirmStart()} disabled={starting}>
                {starting ? '正在启动…' : '确认发送并开始解析'}
              </button>
            </>
          }
        >
          <div className="banner banner-warn">
            解析需要联网，并将下列文字的「章节原文」发送给第三方模型服务。不会上传整份 PDF 原文件；API Key 只保存在本机。请确认你接受本次外发范围。
          </div>
          <table className="table mb-12">
            <tbody>
              <tr>
                <th style={{ width: 110 }}>模型服务</th>
                <td>
                  {options.provider} / {options.model}（{options.baseUrl || '默认地址'}）
                </td>
              </tr>
              <tr>
                <th>章节</th>
                <td>
                  {plan.chapterTitle}（p.{chapter.pageStart}–{chapter.pageEnd}）
                </td>
              </tr>
              <tr>
                <th>发送内容</th>
                <td>
                  文本块 {plan.blocks.length - plan.cachedBlocks} 个（共 {plan.totalChars} 字原文，带页码标记）；缓存命中 {plan.cachedBlocks} 块不发送。
                </td>
              </tr>
              <tr>
                <th>页面图</th>
                <td>
                  {options.allowVision
                    ? '若块内含无文本页（扫描页），会把对应页面渲染为图片随文本一起发送（仅缺失文本的页，不发送整本）。'
                    : '不发送页面图（无文本页需要先 OCR，或勾选「视觉补跑」）。'}
                </td>
              </tr>
              <tr>
                <th>预计费用</th>
                <td>
                  约 {formatYuan(plan.estimatedCostYuan)}（{plan.priceNote}）
                </td>
              </tr>
            </tbody>
          </table>
          <table className="table">
            <thead>
              <tr>
                <th>块</th>
                <th>页码范围</th>
                <th>字数</th>
                <th>缓存</th>
                <th>含无文本页</th>
              </tr>
            </thead>
            <tbody>
              {plan.blocks.map((b) => (
                <tr key={b.blockIndex}>
                  <td>#{b.blockIndex + 1}</td>
                  <td>
                    p.{b.pageStart}–{b.pageEnd}
                  </td>
                  <td>{b.charCount}</td>
                  <td>{b.cached ? '命中' : '发送'}</td>
                  <td>{b.needsOcr ? `是（${b.missingTextPages.join('、')}）` : '否'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}

      {rawView && (
        <Modal title={`块 #${rawView.blockIndex + 1} 原始返回（p.${rawView.pageStart}–${rawView.pageEnd}）`} onClose={() => setRawView(null)} wide>
          <pre className="code">{rawView.rawResponse}</pre>
        </Modal>
      )}
    </div>
  );
}
