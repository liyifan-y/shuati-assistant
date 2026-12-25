import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { call } from '../src/shared/api';
import { THEMES } from '../src/app/themes';
import { makeAppValue, renderWithApp, sampleTree } from './helpers';

vi.mock('../src/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/api')>();
  return { ...actual, call: vi.fn() };
});
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import SettingsPage from '../src/features/settings/SettingsPage';

const callMock = vi.mocked(call);

const appSettings = {
  defaultProvider: 'volcengine',
  providers: [],
  temperature: 0.1,
  timeoutSecs: 120,
  thinking: 'disabled',
  overlapPages: 1,
  maxRetries: 2,
  defaultMode: 'practice',
  defaultPracticeCount: 20,
  uiTheme: 'vscode_light',
  ocrConfidenceThreshold: 0.8,
  ocrMaxConcurrent: 1,
  ocrDpi: 150,
  backupDir: null,
  autoBackupOnStart: true,
  dataRoot: 'D:/data/cpa-study',
  pricePerMillionPromptYuan: 0.8,
  pricePerMillionCompletionYuan: 2.0,
  visionEnabled: true,
  ocrWorkerPath: null,
  appVersion: '0.3.7',
};

const appInfo = {
  dataRoot: 'D:/data/cpa-study',
  dbPath: 'D:/data/cpa-study/cpa-study.db',
  sourcesDir: 'D:/data/cpa-study/sources',
  backupDir: 'D:/data/cpa-study/backups',
  appVersion: '0.3.7',
  platform: 'windows-x86_64',
  ocrWorkerAvailable: true,
};

beforeEach(() => {
  callMock.mockReset();
  callMock.mockImplementation(async (name: string) => {
    if (name === 'get_settings') return appSettings as never;
    if (name === 'get_app_info') return appInfo as never;
    if (name === 'list_backups') return [] as never;
    return null as never;
  });
});

describe('设置 · 外观配色方案', () => {
  it('列出 6 套配色卡片，默认当前为 VS Code Light+，点击其它卡片立即切换并提示', async () => {
    const value = makeAppValue(sampleTree(), { theme: 'vscode_light' });
    renderWithApp(<SettingsPage />, value);
    expect(await screen.findByText('外观 · 配色方案')).toBeInTheDocument();

    const cards = screen.getAllByRole('button', { name: /^配色方案 / });
    expect(cards).toHaveLength(6);
    for (const t of THEMES) {
      expect(screen.getByRole('button', { name: `配色方案 ${t.name}` })).toBeInTheDocument();
    }
    // 当前主题卡片带「当前」标记，其它卡片没有
    const lightCard = screen.getByRole('button', { name: '配色方案 VS Code Light+' });
    expect(lightCard).toHaveAttribute('aria-pressed', 'true');
    expect(within(lightCard).getByText('当前')).toBeInTheDocument();
    const monokaiCard = screen.getByRole('button', { name: '配色方案 Monokai' });
    expect(monokaiCard).toHaveAttribute('aria-pressed', 'false');
    expect(within(monokaiCard).queryByText('当前')).toBeNull();
    expect(screen.getByText(/当前配色：VS Code Light\+（浅色）/)).toBeInTheDocument();
    // 默认主题下「恢复默认」按钮禁用
    expect(screen.getByRole('button', { name: '恢复默认（VS Code Light+）' })).toBeDisabled();

    // 点击已是当前的卡片不重复切换
    await userEvent.click(lightCard);
    expect(value.setTheme).not.toHaveBeenCalled();

    await userEvent.click(monokaiCard);
    expect(value.setTheme).toHaveBeenCalledTimes(1);
    expect(value.setTheme).toHaveBeenCalledWith('monokai');
    expect(value.toast).toHaveBeenCalledWith('已切换配色：Monokai', 'success');
  });

  it('深色主题下：选中标记与「关于」logo 跟随主题，可一键恢复默认', async () => {
    const value = makeAppValue(sampleTree(), { theme: 'tokyo_night' });
    renderWithApp(<SettingsPage />, value);
    expect(await screen.findByText('外观 · 配色方案')).toBeInTheDocument();

    const nightCard = screen.getByRole('button', { name: '配色方案 Tokyo Night' });
    expect(nightCard).toHaveAttribute('aria-pressed', 'true');
    expect(within(nightCard).getByText('当前')).toBeInTheDocument();
    expect(screen.getByText(/当前配色：Tokyo Night（深色）/)).toBeInTheDocument();
    // 「关于」里的 logo 在深色主题切到白色字版本（logo-dark），浅色主题用 logo-light
    const aboutLogo = document.querySelector('.about-logo') as HTMLImageElement;
    expect(aboutLogo.getAttribute('src')).toContain('logo-dark');

    await userEvent.click(screen.getByRole('button', { name: '恢复默认（VS Code Light+）' }));
    expect(value.setTheme).toHaveBeenCalledWith('vscode_light');
    expect(value.toast).toHaveBeenCalledWith('已切换配色：VS Code Light+', 'success');
  });

  it('浅色主题下「关于」logo 使用深色字版本', async () => {
    renderWithApp(<SettingsPage />, makeAppValue(sampleTree(), { theme: 'solarized_light' }));
    await waitFor(() => expect(document.querySelector('.about-logo')).not.toBeNull());
    expect((document.querySelector('.about-logo') as HTMLImageElement).getAttribute('src')).toContain('logo-light');
  });
});
