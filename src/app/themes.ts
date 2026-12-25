/**
 * 配色方案（参考 VS Code 常见主题）。
 * 与 src/app/styles.css 里的 `:root[data-theme="..."]` 变量块一一对应；
 * 这里的 preview 色块用于「设置 → 外观 · 配色方案」的预览卡片。
 */
export type ThemeId = 'vscode_light' | 'solarized_light' | 'vscode_dark' | 'one_dark_pro' | 'monokai' | 'tokyo_night';

export interface ThemePreview {
  /** 页面底色 */
  bg: string;
  /** 侧栏底色 */
  sidebar: string;
  /** 卡片底色 */
  surface: string;
  /** 卡片描边 */
  border: string;
  /** 正文文字色 */
  text: string;
  /** 主色（按钮 / 高亮） */
  primary: string;
  /** 目录：一级学科 / 二级平台 / 三级科目 */
  lv1: string;
  lv2: string;
  lv3: string;
}

export interface ThemeDef {
  id: ThemeId;
  /** 展示名 */
  name: string;
  /** 英文名（副标题） */
  enName: string;
  /** 一句话说明 */
  desc: string;
  /** 是否深色主题（决定「关于」里的 logo 用深色版还是浅色版） */
  dark: boolean;
  preview: ThemePreview;
}

export const DEFAULT_THEME_ID: ThemeId = 'vscode_light';

export const THEMES: readonly ThemeDef[] = [
  {
    id: 'vscode_light',
    name: 'VS Code Light+',
    enName: 'Light+',
    desc: 'VS Code 默认浅色：白底清爽、蓝色主色，最接近原来的阅读习惯',
    dark: false,
    preview: {
      bg: '#f3f3f3',
      sidebar: '#2c2c2c',
      surface: '#ffffff',
      border: '#e1e4e8',
      text: '#4b5563',
      primary: '#007acc',
      lv1: '#0066b8',
      lv2: '#0e7c66',
      lv3: '#a15c00',
    },
  },
  {
    id: 'solarized_light',
    name: 'Solarized Light',
    enName: 'Solarized',
    desc: '护眼米黄纸面：暖色底 + 蓝主色，适合长时间刷题',
    dark: false,
    preview: {
      bg: '#eee8d5',
      sidebar: '#073642',
      surface: '#fdf6e3',
      border: '#e0dac5',
      text: '#586e75',
      primary: '#1a75b5',
      lv1: '#1a6ba3',
      lv2: '#1f7a70',
      lv3: '#a85400',
    },
  },
  {
    id: 'vscode_dark',
    name: 'VS Code Dark+',
    enName: 'Dark+',
    desc: 'VS Code 经典深色：深灰底、蓝色主色、对比清晰',
    dark: true,
    preview: {
      bg: '#1e1e1e',
      sidebar: '#333333',
      surface: '#252526',
      border: '#3c3c3c',
      text: '#b3b3b3',
      primary: '#0e639c',
      lv1: '#569cd6',
      lv2: '#4ec9b0',
      lv3: '#d7ba7d',
    },
  },
  {
    id: 'one_dark_pro',
    name: 'One Dark Pro',
    enName: 'One Dark',
    desc: 'Atom 风格深色：柔和蓝 + 青 + 琥珀，最受欢迎的深色之一',
    dark: true,
    preview: {
      bg: '#1b1f27',
      sidebar: '#21252b',
      surface: '#282c34',
      border: '#3b4048',
      text: '#abb2bf',
      primary: '#61afef',
      lv1: '#61afef',
      lv2: '#56b6c2',
      lv3: '#e5c07b',
    },
  },
  {
    id: 'monokai',
    name: 'Monokai',
    enName: 'Monokai',
    desc: '暖黑底高对比：青 / 绿 / 橙三级色鲜明，一眼分辨层级',
    dark: true,
    preview: {
      bg: '#232420',
      sidebar: '#1e1f1c',
      surface: '#272822',
      border: '#3e3d39',
      text: '#c5c2b0',
      primary: '#66d9ef',
      lv1: '#66d9ef',
      lv2: '#a6e22e',
      lv3: '#fd971f',
    },
  },
  {
    id: 'tokyo_night',
    name: 'Tokyo Night',
    enName: 'Tokyo Night',
    desc: '夜间蓝紫：低亮度护眼，适合晚上刷题',
    dark: true,
    preview: {
      bg: '#1a1b26',
      sidebar: '#16161e',
      surface: '#24283b',
      border: '#363c58',
      text: '#a9b1d6',
      primary: '#7aa2f7',
      lv1: '#7aa2f7',
      lv2: '#73daca',
      lv3: '#e0af68',
    },
  },
];

export const THEME_IDS: readonly ThemeId[] = THEMES.map((t) => t.id);

/** 主题选择缓存在 localStorage（同步读取，避免启动时先闪一下默认浅色） */
export const THEME_STORAGE_KEY = 'cpa-study-theme';

export function isThemeId(v: unknown): v is ThemeId {
  return typeof v === 'string' && (THEME_IDS as readonly string[]).includes(v);
}

/** 未知 / 空值一律回退到默认主题（VS Code Light+） */
export function normalizeThemeId(v: unknown): ThemeId {
  return isThemeId(v) ? v : DEFAULT_THEME_ID;
}

export function getTheme(id: string): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function readCachedTheme(): ThemeId {
  try {
    return normalizeThemeId(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function cacheTheme(id: ThemeId): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, id);
  } catch {
    /* 本地缓存不可用时忽略：仍会从数据库设置读取 */
  }
}

/** 把主题写到 <html data-theme="...">，CSS 变量块据此整站换色 */
export function applyTheme(id: ThemeId): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = normalizeThemeId(id);
}
