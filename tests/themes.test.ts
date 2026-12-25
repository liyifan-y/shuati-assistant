import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_ID,
  THEMES,
  THEME_IDS,
  THEME_STORAGE_KEY,
  applyTheme,
  cacheTheme,
  getTheme,
  isThemeId,
  normalizeThemeId,
  readCachedTheme,
} from '../src/app/themes';

const HEX = /^#[0-9a-f]{6}$/i;

describe('配色方案注册表（参考 VS Code 的 6 套主题）', () => {
  it('恰好 6 套：2 套浅色 + 4 套深色，id 唯一且默认是 VS Code Light+', () => {
    expect(THEMES).toHaveLength(6);
    expect(new Set(THEME_IDS).size).toBe(6);
    expect(DEFAULT_THEME_ID).toBe('vscode_light');
    expect(THEME_IDS).toEqual(['vscode_light', 'solarized_light', 'vscode_dark', 'one_dark_pro', 'monokai', 'tokyo_night']);
    expect(THEMES.filter((t) => !t.dark).map((t) => t.name)).toEqual(['VS Code Light+', 'Solarized Light']);
    expect(THEMES.filter((t) => t.dark).map((t) => t.name)).toEqual(['VS Code Dark+', 'One Dark Pro', 'Monokai', 'Tokyo Night']);
  });

  it('每套主题都有名称、说明与完整色板（预览卡片用）', () => {
    for (const t of THEMES) {
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.enName.length).toBeGreaterThan(0);
      expect(t.desc.length).toBeGreaterThan(0);
      for (const key of ['bg', 'sidebar', 'surface', 'border', 'text', 'primary', 'lv1', 'lv2', 'lv3'] as const) {
        expect(t.preview[key], `${t.id}.${key}`).toMatch(HEX);
      }
    }
  });

  it('未知 / 空主题 id 一律回退到默认 VS Code Light+', () => {
    expect(isThemeId('monokai')).toBe(true);
    expect(isThemeId('neon')).toBe(false);
    expect(isThemeId(null)).toBe(false);
    expect(normalizeThemeId('tokyo_night')).toBe('tokyo_night');
    expect(normalizeThemeId('neon')).toBe(DEFAULT_THEME_ID);
    expect(normalizeThemeId(undefined)).toBe(DEFAULT_THEME_ID);
    expect(getTheme('not-exist').id).toBe(DEFAULT_THEME_ID);
  });

  it('本地缓存读写与 <html data-theme> 应用', () => {
    expect(readCachedTheme()).toBe(DEFAULT_THEME_ID);
    cacheTheme('one_dark_pro');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('one_dark_pro');
    expect(readCachedTheme()).toBe('one_dark_pro');

    applyTheme('vscode_dark');
    expect(document.documentElement.dataset.theme).toBe('vscode_dark');
    applyTheme('bogus' as never);
    expect(document.documentElement.dataset.theme).toBe(DEFAULT_THEME_ID);
    expect(readCachedTheme()).toBe('one_dark_pro');

    // 缓存里是脏数据时也回退默认主题
    window.localStorage.setItem(THEME_STORAGE_KEY, 'garbage');
    expect(readCachedTheme()).toBe(DEFAULT_THEME_ID);
  });
});
