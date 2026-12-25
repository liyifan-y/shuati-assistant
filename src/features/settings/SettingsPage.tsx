import { useCallback, useEffect, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import logoDark from '../../assets/logo-dark.png';
import logoLight from '../../assets/logo-light.png';
import { useApp } from '../../app/AppContext';
import { DEFAULT_THEME_ID, THEMES, getTheme, type ThemeDef } from '../../app/themes';
import Modal from '../../components/Modal';
import { call, errorMessage } from '../../shared/api';
import type { AppInfo, AppSettings, BackupInfo, PracticeMode, RestorePreview } from '../../shared/contracts/domain';
import { MODE_LABELS, formatDateTime } from '../../shared/format';

interface PracticeDraft {
  defaultMode: PracticeMode;
  defaultPracticeCount: string;
}

function draftFrom(s: AppSettings): PracticeDraft {
  return {
    defaultMode: s.defaultMode,
    defaultPracticeCount: String(s.defaultPracticeCount),
  };
}

export default function SettingsPage() {
  const { toast, reloadTree, theme, setTheme } = useApp();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [draft, setDraft] = useState<PracticeDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RestorePreview | null>(null);

  const reload = useCallback(async () => {
    try {
      const [s, i, b] = await Promise.all([call('get_settings'), call('get_app_info'), call('list_backups')]);
      setSettings(s);
      setInfo(i);
      setBackups(b ?? []);
      setDraft((prev) => prev ?? draftFrom(s));
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }, [toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const patchDraft = (p: Partial<PracticeDraft>) => setDraft((prev) => (prev ? { ...prev, ...p } : prev));

  const pickTheme = (t: ThemeDef) => {
    if (theme === t.id) return;
    setTheme(t.id);
    toast(`已切换配色：${t.name}`, 'success');
  };

  const saveGeneral = async () => {
    if (!draft) return;
    const count = Number(draft.defaultPracticeCount);
    if (!Number.isInteger(count) || count < 1 || count > 500) {
      toast('默认随机题数需为 1~500 的整数', 'error');
      return;
    }
    setBusy(true);
    try {
      const updated = await call('update_settings', {
        patch: { defaultMode: draft.defaultMode, defaultPracticeCount: count },
      });
      setSettings(updated);
      setDraft(draftFrom(updated));
      toast('刷题默认设置已保存', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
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
      setPreview(await call('preview_restore', { packagePath }));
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
    if (!window.confirm('恢复会先用备份包内容替换当前的数据库、PDF 与收件箱目录（替换前会自动创建当前数据的安全快照）。确定继续吗？')) return;
    setBusy(true);
    try {
      const r = await call('restore_backup', { packagePath: preview.packagePath });
      setPreview(null);
      toast(r.message + (r.safetySnapshotPath ? `（恢复前快照：${r.safetySnapshotPath}）` : ''), 'success');
      setDraft(null);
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
    if (!window.confirm(`把数据目录迁移到：\n${dir}\n\n将把当前数据库、已入库 PDF 与收件箱文件复制到新目录，并在校验后切换。继续吗？`)) return;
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
          <div className="page-sub">外观配色、刷题默认、本地数据目录与备份恢复。全部保存在本机，离线可用。</div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>外观 · 配色方案</span>
          <span className="small muted">参考 VS Code 的 6 套配色：2 套浅色 + 4 套深色；点击卡片立即生效并自动保存</span>
        </div>
        <div className="theme-grid" role="group" aria-label="配色方案">
          {THEMES.map((t) => {
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`theme-card ${active ? 'is-active' : ''}`}
                onClick={() => pickTheme(t)}
                aria-pressed={active}
                aria-label={`配色方案 ${t.name}`}
                data-theme-id={t.id}
                title={t.desc}
              >
                <span className="theme-preview" style={{ background: t.preview.bg }} aria-hidden="true">
                  <span className="theme-preview-side" style={{ background: t.preview.sidebar }}>
                    <span className="tp-dot" style={{ background: t.preview.primary }} />
                    <span className="tp-dot" style={{ background: t.preview.text, opacity: 0.5 }} />
                    <span className="tp-dot" style={{ background: t.preview.text, opacity: 0.5 }} />
                    <span className="tp-dot" style={{ background: t.preview.text, opacity: 0.5 }} />
                  </span>
                  <span className="theme-preview-main">
                    <span className="tp-level" style={{ background: t.preview.lv1, width: '72%' }} />
                    <span className="tp-level" style={{ background: t.preview.lv2, width: '58%' }} />
                    <span className="tp-level" style={{ background: t.preview.lv3, width: '46%' }} />
                    <span className="tp-card" style={{ background: t.preview.surface, borderColor: t.preview.border }}>
                      <span className="tp-text" style={{ background: t.preview.text, opacity: 0.8, width: '82%' }} />
                      <span className="tp-text" style={{ background: t.preview.text, opacity: 0.45, width: '62%' }} />
                      <span className="tp-btn" style={{ background: t.preview.primary }} />
                    </span>
                  </span>
                </span>
                <span className="theme-meta">
                  <span className="theme-name-row">
                    <span className="theme-name">{t.name}</span>
                    <span className={`badge ${t.dark ? 'badge-gray' : 'badge-blue'}`}>{t.dark ? '深色' : '浅色'}</span>
                    {active && <span className="badge badge-green">当前</span>}
                  </span>
                  <span className="theme-desc small muted">{t.desc}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="row row-wrap mt-12">
          <span className="small muted">
            当前配色：{getTheme(theme).name}（{getTheme(theme).dark ? '深色' : '浅色'}）
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => pickTheme(getTheme(DEFAULT_THEME_ID))}
            disabled={theme === DEFAULT_THEME_ID}
          >
            恢复默认（VS Code Light+）
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">刷题默认</div>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">默认练习模式</span>
            <select className="select" value={draft.defaultMode} onChange={(e) => patchDraft({ defaultMode: e.target.value as PracticeMode })} aria-label="默认练习模式">
              {Object.keys(MODE_LABELS).map((k) => (
                <option key={k} value={k}>
                  {MODE_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">默认随机题数（1~500）</span>
            <input
              className="input"
              type="number"
              min={1}
              max={500}
              value={draft.defaultPracticeCount}
              onChange={(e) => patchDraft({ defaultPracticeCount: e.target.value })}
              aria-label="默认随机题数"
            />
          </label>
        </div>
        <div className="row mt-12">
          <button type="button" className="btn btn-primary" onClick={() => void saveGeneral()} disabled={busy}>
            保存刷题默认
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
          <span className="small muted">备份包含数据库、原 PDF 与收件箱上传文件；软件不接入在线模型，不保存 API Key</span>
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
                    <span className="badge badge-gray">{b.kind === 'auto' ? '自动' : b.kind === 'manual' ? '手动' : b.kind === 'migration' ? '迁移包' : b.kind}</span>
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
        {/* 浅色主题用深色字 logo，深色主题用白色字 logo */}
        <img className="about-logo" src={getTheme(theme).dark ? logoDark : logoLight} alt="" aria-hidden="true" />
        <div className="small muted">
          <div>综合刷题助手 v{info.appVersion} · {info.platform}</div>
          <div className="mt-8">纯本地单机：无账号、无云同步、无遥测、无自动更新；全部功能离线可用。</div>
          <div className="mt-8">多考试通用：目录为 学科 → 平台 → 科目 → 章节。点「＋ 学科」建考试（如 注册会计师 / 中级会计职称 / 税务师），再在学科下建平台、平台下建科目、科目下建章节——每个平台拥有自己独立的科目列表（例如 粉笔 → 行测 → 言语理解）。</div>
          <div className="mt-8">原 PDF 与上传的题目/答案 PDF 只保存在本机数据目录；题目由助手解析入库，不经过在线模型。</div>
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
