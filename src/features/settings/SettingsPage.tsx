import { useCallback, useEffect, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { useApp } from '../../app/AppContext';
import Modal from '../../components/Modal';
import { call, errorMessage } from '../../shared/api';
import type { AppInfo, AppSettings, BackupInfo, PracticeMode, RestorePreview, ThinkingMode } from '../../shared/contracts/domain';
import { MODE_LABELS, formatDateTime } from '../../shared/format';

interface GeneralDraft {
  defaultProvider: string;
  temperature: string;
  timeoutSecs: string;
  thinking: ThinkingMode;
  overlapPages: string;
  maxRetries: string;
  defaultMode: PracticeMode;
  defaultPracticeCount: string;
  ocrConfidenceThreshold: string;
  ocrDpi: string;
  ocrWorkerPath: string;
  priceIn: string;
  priceOut: string;
  visionEnabled: boolean;
}

function draftFrom(s: AppSettings): GeneralDraft {
  return {
    defaultProvider: s.defaultProvider,
    temperature: String(s.temperature),
    timeoutSecs: String(s.timeoutSecs),
    thinking: s.thinking,
    overlapPages: String(s.overlapPages),
    maxRetries: String(s.maxRetries),
    defaultMode: s.defaultMode,
    defaultPracticeCount: String(s.defaultPracticeCount),
    ocrConfidenceThreshold: String(s.ocrConfidenceThreshold),
    ocrDpi: String(s.ocrDpi),
    ocrWorkerPath: s.ocrWorkerPath ?? '',
    priceIn: String(s.pricePerMillionPromptYuan),
    priceOut: String(s.pricePerMillionCompletionYuan),
    visionEnabled: s.visionEnabled,
  };
}

export default function SettingsPage() {
  const { toast, reloadTree } = useApp();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [draft, setDraft] = useState<GeneralDraft | null>(null);
  const [providerDraft, setProviderDraft] = useState<Record<string, { baseUrl: string; model: string }>>({});
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    try {
      const [s, i, b] = await Promise.all([call('get_settings'), call('get_app_info'), call('list_backups')]);
      setSettings(s);
      setInfo(i);
      setBackups(b);
      setDraft((prev) => prev ?? draftFrom(s));
      setProviderDraft((prev) => {
        if (Object.keys(prev).length > 0) return prev;
        const map: Record<string, { baseUrl: string; model: string }> = {};
        for (const p of s.providers) map[p.provider] = { baseUrl: p.baseUrl, model: p.model };
        return map;
      });
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const patchDraft = (p: Partial<GeneralDraft>) => setDraft((prev) => (prev ? { ...prev, ...p } : prev));

  const saveGeneral = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const updated = await call('update_settings', {
        patch: {
          defaultProvider: draft.defaultProvider,
          temperature: Number(draft.temperature),
          timeoutSecs: Number(draft.timeoutSecs),
          thinking: draft.thinking,
          overlapPages: Number(draft.overlapPages),
          maxRetries: Number(draft.maxRetries),
          defaultMode: draft.defaultMode,
          defaultPracticeCount: Number(draft.defaultPracticeCount),
          ocrConfidenceThreshold: Number(draft.ocrConfidenceThreshold),
          ocrDpi: Number(draft.ocrDpi),
          ocrWorkerPath: draft.ocrWorkerPath.trim() === '' ? null : draft.ocrWorkerPath.trim(),
          pricePerMillionPromptYuan: Number(draft.priceIn),
          pricePerMillionCompletionYuan: Number(draft.priceOut),
          visionEnabled: draft.visionEnabled,
        },
      });
      setSettings(updated);
      setDraft(draftFrom(updated));
      toast('设置已保存', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveProvider = async (provider: string) => {
    const d = providerDraft[provider];
    if (!d) return;
    setBusy(true);
    try {
      const updated = await call('update_settings', {
        patch: { providerBaseUrl: { provider, value: d.baseUrl }, providerModel: { provider, value: d.model } },
      });
      setSettings(updated);
      toast('模型配置已保存', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveKey = async (provider: string) => {
    const key = (keyInputs[provider] ?? '').trim();
    if (!key) {
      toast('请先输入 API Key', 'info');
      return;
    }
    setBusy(true);
    try {
      await call('set_api_key', { provider, apiKey: key });
      setKeyInputs((prev) => ({ ...prev, [provider]: '' }));
      const s = await call('get_settings');
      setSettings(s);
      toast('API Key 已加密保存到本机凭据存储（不进入数据库、日志或备份）', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async (provider: string) => {
    if (!window.confirm('清除已保存的 API Key？清除后无法调用该模型服务，直到重新填写。')) return;
    setBusy(true);
    try {
      await call('clear_api_key', { provider });
      const s = await call('get_settings');
      setSettings(s);
      toast('已清除 API Key', 'info');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const testProvider = async (provider: string) => {
    setTesting(provider);
    try {
      const r = await call('test_provider_connection', { provider });
      setTestResults((prev) => ({ ...prev, [provider]: `${r.ok ? '成功' : '失败'}：${r.message}（${r.latencyMs}ms）` }));
      toast(r.ok ? '连接成功' : r.message, r.ok ? 'success' : 'error');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setTesting(null);
    }
  };

  const doBackup = async () => {
    setBusy(true);
    try {
      const b = await call('create_backup', { kind: 'manual' });
      toast(`备份已创建：${b.fileName}（${Math.round(b.byteSize / 1024)} KB）`, 'success');
      setBackups(await call('list_backups'));
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doExport = async () => {
    let dest: string | string[] | null = null;
    try {
      dest = (await save({ defaultPath: `cpa-migration-${new Date().toISOString().slice(0, 10)}.zip`, filters: [{ name: '迁移包', extensions: ['zip'] }] })) as string | string[] | null;
    } catch (e) {
      toast(`无法打开保存对话框：${errorMessage(e)}`, 'error');
      return;
    }
    const path = Array.isArray(dest) ? dest[0] : dest;
    if (!path) return;
    setBusy(true);
    try {
      const b = await call('export_migration_package', { destPath: path });
      toast(`迁移包已导出：${b.path}（${Math.round(b.byteSize / 1024)} KB）`, 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doPreviewRestore = async (packagePath: string) => {
    setBusy(true);
    try {
      const p = await call('preview_restore', { packagePath });
      setPreview(p);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const pickBackupToRestore = async () => {
    let picked: string | string[] | null = null;
    try {
      picked = (await open({ multiple: false, filters: [{ name: '备份/迁移包', extensions: ['zip'] }] })) as string | string[] | null;
    } catch (e) {
      toast(`无法打开文件选择框：${errorMessage(e)}`, 'error');
      return;
    }
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (path) await doPreviewRestore(path);
  };

  const confirmRestore = async () => {
    if (!preview) return;
    if (!window.confirm('恢复会先用备份包内容替换当前的数据库与 PDF 目录（替换前会自动创建当前数据的安全快照）。确定继续吗？')) return;
    setBusy(true);
    try {
      const r = await call('restore_backup', { packagePath: preview.packagePath });
      setPreview(null);
      toast(r.message + (r.safetySnapshotPath ? `（恢复前快照：${r.safetySnapshotPath}）` : ''), 'success');
      setDraft(null);
      setProviderDraft({});
      await reload();
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const changeRoot = async () => {
    let picked: string | string[] | null = null;
    try {
      picked = (await open({ directory: true, multiple: false })) as string | string[] | null;
    } catch (e) {
      toast(`无法打开目录选择框：${errorMessage(e)}`, 'error');
      return;
    }
    const dir = Array.isArray(picked) ? picked[0] : picked;
    if (!dir) return;
    if (!window.confirm(`把数据目录迁移到：\n${dir}\n\n将把当前数据库与已导入的 PDF 复制到新目录，并在校验后切换。继续吗？`)) return;
    setBusy(true);
    try {
      const updated = await call('change_data_root', { newRoot: dir, moveExisting: true });
      setSettings(updated);
      setDraft(draftFrom(updated));
      toast('数据目录已迁移并切换', 'success');
      await reload();
      await reloadTree();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!settings || !draft || !info) {
    return (
      <div className="page">
        <div className="page-head">
          <div className="page-title">设置</div>
        </div>
        <div className="empty">加载中…</div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">设置</div>
          <div className="page-sub">模型服务、API Key、解析/OCR 默认参数、数据目录与备份恢复。全部保存在本机。</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>模型服务与 API Key</span>
          <span className="small muted">Key 只存入 Windows DPAPI 保护的本机凭据目录，不进入数据库/日志/备份/导出</span>
        </div>
        {settings.providers.map((p) => {
          const d = providerDraft[p.provider] ?? { baseUrl: p.baseUrl, model: p.model };
          return (
            <div key={p.provider} className="source-item" style={{ marginBottom: 10 }}>
              <div className="grow">
                <div className="row row-wrap">
                  <strong>{p.label}</strong>
                  <span className="badge badge-gray">{p.provider}</span>
                  {p.apiKeyConfigured ? <span className="badge badge-green">已配置 Key</span> : <span className="badge badge-amber">未配置 Key</span>}
                  {p.visionCapable && <span className="badge badge-blue">支持图片输入</span>}
                  {settings.defaultProvider === p.provider && <span className="badge badge-blue">默认解析服务</span>}
                </div>
                <div className="form-grid mt-8">
                  <label className="field">
                    <span className="field-label">Base URL</span>
                    <input
                      className="input input-sm mono"
                      value={d.baseUrl}
                      placeholder="https://…/v1"
                      onChange={(e) => setProviderDraft((prev) => ({ ...prev, [p.provider]: { ...d, baseUrl: e.target.value } }))}
                      aria-label={`${p.provider} Base URL`}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">模型名</span>
                    <input
                      className="input input-sm"
                      value={d.model}
                      placeholder="模型名（可随时更换）"
                      onChange={(e) => setProviderDraft((prev) => ({ ...prev, [p.provider]: { ...d, model: e.target.value } }))}
                      aria-label={`${p.provider} 模型名`}
                    />
                  </label>
                  <div className="field" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="btn btn-sm" onClick={() => void saveProvider(p.provider)} disabled={busy}>
                      保存地址与模型
                    </button>
                  </div>
                </div>
                <div className="row row-wrap mt-8">
                  <input
                    className="input input-sm"
                    type="password"
                    autoComplete="off"
                    style={{ maxWidth: 320 }}
                    placeholder={p.apiKeyConfigured ? '已保存（不回显）；输入新 Key 可覆盖' : '粘贴 API Key（密码框输入，不回显）'}
                    value={keyInputs[p.provider] ?? ''}
                    onChange={(e) => setKeyInputs((prev) => ({ ...prev, [p.provider]: e.target.value }))}
                    aria-label={`${p.provider} API Key`}
                  />
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void saveKey(p.provider)} disabled={busy || !(keyInputs[p.provider] ?? '').trim()}>
                    保存 Key
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => void testProvider(p.provider)} disabled={testing === p.provider || !p.apiKeyConfigured}>
                    {testing === p.provider ? '测试中…' : '测试连接'}
                  </button>
                  {p.apiKeyConfigured && (
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => void clearKey(p.provider)} disabled={busy}>
                      清除 Key
                    </button>
                  )}
                </div>
                {testResults[p.provider] && <div className="small muted mt-8">测试结果：{testResults[p.provider]}</div>}
              </div>
            </div>
          );
        })}
        <div className="small muted">
          默认解析服务（新增题目解析时默认选中）：
          <select className="select input-sm" style={{ width: 'auto', display: 'inline-block', marginLeft: 6 }} value={draft.defaultProvider} onChange={(e) => patchDraft({ defaultProvider: e.target.value })} aria-label="默认解析服务">
            {settings.providers.map((p) => (
              <option key={p.provider} value={p.provider}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>解析默认参数与费用估算</span>
          <span className="small muted">费用为估算值（元 / 百万 token），不代表账单实值</span>
        </div>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">温度（0~2）</span>
            <input className="input" type="number" step="0.05" min={0} max={2} value={draft.temperature} onChange={(e) => patchDraft({ temperature: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">超时（秒）</span>
            <input className="input" type="number" min={5} max={600} value={draft.timeoutSecs} onChange={(e) => patchDraft({ timeoutSecs: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">默认思考模式</span>
            <select className="select" value={draft.thinking} onChange={(e) => patchDraft({ thinking: e.target.value as ThinkingMode })}>
              <option value="disabled">关闭（推荐）</option>
              <option value="enabled">开启</option>
              <option value="auto">服务默认</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">块间重叠页数</span>
            <select className="select" value={draft.overlapPages} onChange={(e) => patchDraft({ overlapPages: e.target.value })}>
              <option value="1">1 页（默认）</option>
              <option value="2">2 页</option>
              <option value="0">0 页</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">自动重试次数（0~5）</span>
            <input className="input" type="number" min={0} max={5} value={draft.maxRetries} onChange={(e) => patchDraft({ maxRetries: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">输入单价（元 / 百万 token）</span>
            <input className="input" type="number" step="0.01" min={0} value={draft.priceIn} onChange={(e) => patchDraft({ priceIn: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">输出单价（元 / 百万 token）</span>
            <input className="input" type="number" step="0.01" min={0} value={draft.priceOut} onChange={(e) => patchDraft({ priceOut: e.target.value })} />
          </label>
        </div>
        <div className="row row-wrap mt-12">
          <label className="checkbox">
            <input type="checkbox" checked={draft.visionEnabled} onChange={(e) => patchDraft({ visionEnabled: e.target.checked })} />
            允许在解析设置中使用视觉补跑（仍需每次在确认框二次确认）
          </label>
        </div>
      </div>

      <div className="card">
        <div className="card-title">刷题与 OCR 默认参数</div>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">默认练习模式</span>
            <select className="select" value={draft.defaultMode} onChange={(e) => patchDraft({ defaultMode: e.target.value as PracticeMode })}>
              {Object.keys(MODE_LABELS).map((k) => (
                <option key={k} value={k}>
                  {MODE_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">默认随机题数</span>
            <input className="input" type="number" min={1} max={500} value={draft.defaultPracticeCount} onChange={(e) => patchDraft({ defaultPracticeCount: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">OCR 平均置信度阈值（0.3~0.999）</span>
            <input className="input" type="number" step="0.01" min={0.3} max={0.999} value={draft.ocrConfidenceThreshold} onChange={(e) => patchDraft({ ocrConfidenceThreshold: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">OCR 渲染 DPI（72~400）</span>
            <input className="input" type="number" min={72} max={400} value={draft.ocrDpi} onChange={(e) => patchDraft({ ocrDpi: e.target.value })} />
          </label>
          <label className="field" style={{ gridColumn: 'span 2' }}>
            <span className="field-label">OCR worker 路径（留空时自动查找：优先打包资源 ocr_worker.exe，其次开发环境 worker/ocr/src/ocr_worker.py）</span>
            <input className="input input-sm mono" value={draft.ocrWorkerPath} onChange={(e) => patchDraft({ ocrWorkerPath: e.target.value })} placeholder="可选：C:\...\ocr_worker.exe 或 ocr_worker.py" />
          </label>
        </div>
        <div className="small muted mt-8">
          OCR 组件状态：{info.ocrWorkerAvailable ? '可用' : '未检测到（扫描页 OCR 与视觉补跑不可用；可设置 worker 路径或环境变量 CPA_OCR_PYTHON）'}
        </div>
        <div className="row mt-12">
          <button type="button" className="btn btn-primary" onClick={() => void saveGeneral()} disabled={busy}>
            保存以上设置
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setDraft(draftFrom(settings));
              toast('已还原为已保存的设置', 'info');
            }}
            disabled={busy}
          >
            还原
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>数据目录与备份</span>
          <span className="small muted">备份包含数据库 + 原 PDF + manifest/checksum，不含 API Key</span>
        </div>
        <div className="small">
          <div>
            <strong>数据目录：</strong>
            <span className="mono">{info.dataRoot}</span>
          </div>
          <div className="mt-8">
            <strong>数据库：</strong>
            <span className="mono">{info.dbPath}</span>
          </div>
          <div className="mt-8">
            <strong>备份目录：</strong>
            <span className="mono">{info.backupDir}</span>
          </div>
        </div>
        <div className="row row-wrap mt-12">
          <button type="button" className="btn" onClick={() => void changeRoot()} disabled={busy}>
            更改数据目录并迁移…
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void doBackup()} disabled={busy}>
            立即备份
          </button>
          <button type="button" className="btn" onClick={() => void doExport()} disabled={busy}>
            导出完整迁移包…
          </button>
          <button type="button" className="btn" onClick={() => void pickBackupToRestore()} disabled={busy}>
            从备份/迁移包恢复…
          </button>
        </div>
        {backups.length > 0 && (
          <table className="table mt-12">
            <thead>
              <tr>
                <th>文件名</th>
                <th>类型</th>
                <th>创建时间</th>
                <th>大小</th>
                <th>schema</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.path}>
                  <td className="mono">{b.fileName}</td>
                  <td>
                    <span className="badge badge-gray">{b.kind === 'auto' ? '自动' : b.kind === 'manual' ? '手动' : b.kind}</span>
                  </td>
                  <td className="small">{formatDateTime(b.createdAt)}</td>
                  <td className="small">{Math.max(1, Math.round(b.byteSize / 1024))} KB</td>
                  <td>v{b.schemaVersion}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => void doPreviewRestore(b.path)} disabled={busy}>
                      预览并恢复
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <div className="card-title">关于</div>
        <div className="small muted">
          <div>CPA 本地刷题 v{info.appVersion} · {info.platform}</div>
          <div className="mt-8">V1 纯本地单机：无账号、无云同步、无遥测、无自动更新。断网时除「AI 解析」外全部功能可用。</div>
          <div className="mt-8">原 PDF 只保存在本机数据目录；发送给模型前会明确告知将发送的章节、页范围与文本/页面图，并需你确认。</div>
        </div>
      </div>

      {preview && (
        <Modal
          title="恢复备份预览"
          onClose={() => setPreview(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setPreview(null)} disabled={busy}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void confirmRestore()} disabled={busy || !preview.valid}>
                确认恢复（先创建当前数据安全快照）
              </button>
            </>
          }
        >
          <div className={`banner ${preview.valid ? 'banner-success' : 'banner-error'}`}>{preview.valid ? '备份包校验通过，可以恢复。' : `备份包校验未通过：${preview.problems.join('；')}`}</div>
          <table className="table">
            <tbody>
              <tr>
                <th style={{ width: 130 }}>来源文件</th>
                <td className="mono">{preview.packagePath}</td>
              </tr>
              <tr>
                <th>创建时间</th>
                <td>{formatDateTime(preview.manifest.createdAt)}</td>
              </tr>
              <tr>
                <th>类型 / 版本</th>
                <td>
                  {preview.manifest.kind} · 格式 v{preview.manifest.formatVersion} · schema v{preview.manifest.schemaVersion} · 应用 {preview.manifest.appVersion}
                </td>
              </tr>
              <tr>
                <th>包含内容</th>
                <td>
                  {preview.manifest.includes.join('、')} · {preview.manifest.fileCount} 个文件 · {Math.max(1, Math.round(preview.manifest.totalBytes / 1024))} KB（解压前）
                </td>
              </tr>
              <tr>
                <th>恢复后数据</th>
                <td>
                  题目 <strong>{preview.questionCount}</strong> · 章节 <strong>{preview.chapterCount}</strong> · 资料文件 <strong>{preview.sourceCount}</strong> · 作答记录 <strong>{preview.attemptCount}</strong>
                </td>
              </tr>
              <tr>
                <th>目标数据目录</th>
                <td className="mono">{preview.targetDataRoot}</td>
              </tr>
            </tbody>
          </table>
          {preview.problems.length > 0 && (
            <div className="banner banner-error mt-12" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
              {preview.problems.map((p, i) => (
                <div key={i} className="small">
                  {p}
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
