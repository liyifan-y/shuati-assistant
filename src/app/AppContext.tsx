import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  CatalogueTree,
  ChapterNode,
  DisciplineNode,
  MaterialNode,
  PlatformNode,
  SourceDocumentDto,
  SubjectNode,
} from '../shared/contracts/domain';
import { call, errorMessage } from '../shared/api';
import { applyTheme, cacheTheme, normalizeThemeId, readCachedTheme, type ThemeId } from './themes';

export type ViewKey = 'catalog' | 'editor' | 'practice' | 'stats' | 'settings';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
}

/** 章节在四级目录中的完整定位：学科 → 平台 → 科目 → 资料（内部容器）→ 章节 */
export interface ChapterLocation {
  discipline: DisciplineNode;
  platform: PlatformNode;
  subject: SubjectNode;
  material: MaterialNode;
  chapter: ChapterNode;
}

export interface MaterialLocation {
  disciplineName: string;
  platformName: string;
  subjectName: string;
  material: MaterialNode;
}

/**
 * 题库目录树的展开/收起状态。放在 App 级别而不是 CatalogPage 内部，
 * 这样切到「改题 / 刷题 / 统计 / 设置」再切回「题库」时，用户的折叠状态不会丢、不会被重新全部展开。
 */
export interface CatalogTreeUi {
  expandedDisciplines: Set<string>;
  expandedPlatforms: Set<string>;
  collapsedSubjects: Set<string>;
}

/** 默认全部折叠：打开软件时只看到一级学科，由用户按需展开（之后切模块会保持离开时的状态） */
export function emptyCatalogTreeUi(): CatalogTreeUi {
  return {
    expandedDisciplines: new Set<string>(),
    expandedPlatforms: new Set<string>(),
    collapsedSubjects: new Set<string>(),
  };
}

export interface AppContextValue {
  view: ViewKey;
  setView: (v: ViewKey) => void;
  /** 上传/操作的目标科目：可以只选科目（如整本上传），此时 chapterId 为空 */
  subjectId: string | null;
  setSubjectId: (id: string | null) => void;
  chapterId: string | null;
  setChapterId: (id: string | null) => void;
  materialId: string | null;
  setMaterialId: (id: string | null) => void;
  tree: CatalogueTree | null;
  treeError: string | null;
  reloadTree: () => Promise<void>;
  /** 题库目录的展开/收起状态（切模块保持） */
  catalogUi: CatalogTreeUi;
  saveCatalogUi: (ui: CatalogTreeUi) => void;
  /** 当前配色方案（参考 VS Code 的 6 套，默认 VS Code Light+） */
  theme: ThemeId;
  /** 切换配色：立即生效 + 本地缓存 + 写入数据库设置（保存失败会提示，但本次会话仍保持所选配色） */
  setTheme: (id: ThemeId) => void;
  toasts: Toast[];
  toast: (message: string, kind?: Toast['kind']) => void;
  dismissToast: (id: number) => void;
  findChapter: (id: string | null) => ChapterLocation | null;
  findMaterial: (id: string | null) => MaterialNode | null;
  findSource: (id: string | null) => SourceDocumentDto | null;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp 必须在 AppContext.Provider 内使用');
  return ctx;
}

export function findChapterInTree(tree: CatalogueTree | null, id: string | null): ChapterLocation | null {
  if (!tree || !id) return null;
  for (const d of tree.disciplines) {
    for (const p of d.platforms) {
      for (const s of p.subjects) {
        for (const m of s.materials) {
          const ch = m.chapters.find((c) => c.id === id);
          if (ch) return { discipline: d, platform: p, subject: s, material: m, chapter: ch };
        }
      }
    }
  }
  return null;
}

export function findMaterialInTree(tree: CatalogueTree | null, id: string | null): MaterialNode | null {
  if (!tree || !id) return null;
  for (const d of tree.disciplines) {
    for (const p of d.platforms) {
      for (const s of p.subjects) {
        for (const m of s.materials) {
          if (m.id === id) return m;
        }
      }
    }
  }
  return null;
}

/** 科目在四级目录中的位置（只选科目、尚未选章节时使用） */
export interface SubjectLocation {
  discipline: DisciplineNode;
  platform: PlatformNode;
  subject: SubjectNode;
}

export function findSubjectInTree(tree: CatalogueTree | null, id: string | null): SubjectLocation | null {
  if (!tree || !id) return null;
  for (const d of tree.disciplines) {
    for (const p of d.platforms) {
      const s = p.subjects.find((x) => x.id === id);
      if (s) return { discipline: d, platform: p, subject: s };
    }
  }
  return null;
}

/** 摊平全部 学科 / 平台 / 科目 / 资料（下拉选择、章节列表等复用） */
export function allMaterials(tree: CatalogueTree | null): MaterialLocation[] {
  if (!tree) return [];
  const out: MaterialLocation[] = [];
  for (const d of tree.disciplines) {
    for (const p of d.platforms) {
      for (const s of p.subjects) {
        for (const m of s.materials) {
          out.push({ disciplineName: d.name, platformName: p.name, subjectName: s.name, material: m });
        }
      }
    }
  }
  return out;
}

/** 供各页面复用的树加载 + 轻提示 hook 逻辑（组合在 App 内） */
export function useAppState(): AppContextValue {
  const [view, setView] = useState<ViewKey>('catalog');
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [materialId, setMaterialId] = useState<string | null>(null);
  const [tree, setTree] = useState<CatalogueTree | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [catalogUi, setCatalogUi] = useState<CatalogTreeUi>(() => emptyCatalogTreeUi());
  const [theme, setThemeState] = useState<ThemeId>(() => readCachedTheme());
  const themeTouchedRef = useRef(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const saveCatalogUi = useCallback((ui: CatalogTreeUi) => {
    setCatalogUi(ui);
  }, []);

  const toast = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, kind === 'error' ? 6000 : 3000);
  }, []);

  // 主题变化时立刻写到 <html data-theme> 并缓存（首帧就用缓存值，避免闪白）
  useEffect(() => {
    applyTheme(theme);
    cacheTheme(theme);
  }, [theme]);

  // 启动时从数据库设置同步一次主题（以数据库为准，覆盖本地缓存；失败时静默沿用缓存）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const s = await call('get_settings');
        if (cancelled || themeTouchedRef.current) return;
        const saved = normalizeThemeId(s?.uiTheme);
        setThemeState((prev) => (prev === saved ? prev : saved));
      } catch {
        /* 设置读取失败不打扰用户，继续用本地缓存的主题 */
      }
    })();
    return () => {
      cancelled = true;
    };
    // 只在挂载时同步一次；后续切换由 setTheme 负责持久化
  }, []);

  const setTheme = useCallback(
    (id: ThemeId) => {
      themeTouchedRef.current = true;
      const next = normalizeThemeId(id);
      setThemeState(next);
      applyTheme(next);
      cacheTheme(next);
      void call('update_settings', { patch: { uiTheme: next } }).catch((e) => {
        toast(`配色已切换，但保存失败：${errorMessage(e)}`, 'error');
      });
    },
    [toast],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const reloadTree = useCallback(async () => {
    try {
      const t = await call('get_catalogue_tree');
      setTree(t);
      setTreeError(null);
    } catch (e) {
      setTreeError(errorMessage(e));
    }
  }, []);

  const findChapter = useCallback((id: string | null) => findChapterInTree(tree, id), [tree]);
  const findMaterial = useCallback((id: string | null) => findMaterialInTree(tree, id), [tree]);
  const findSource = useCallback(
    (id: string | null): SourceDocumentDto | null => {
      if (!tree || !id) return null;
      for (const d of tree.disciplines) {
        for (const p of d.platforms) {
          for (const s of p.subjects) {
            for (const m of s.materials) {
              const src = m.sources.find((x) => x.id === id);
              if (src) return src;
            }
          }
        }
      }
      return null;
    },
    [tree],
  );

  // reloadTree 初始加载由 App 的 useEffect 调用
  return useMemo(
    () => ({
      view,
      setView,
      subjectId,
      setSubjectId,
      chapterId,
      setChapterId,
      materialId,
      setMaterialId,
      tree,
      treeError,
      reloadTree,
      catalogUi,
      saveCatalogUi,
      theme,
      setTheme,
      toasts,
      toast,
      dismissToast,
      findChapter,
      findMaterial,
      findSource,
    }),
    [view, subjectId, chapterId, materialId, tree, treeError, reloadTree, catalogUi, saveCatalogUi, theme, setTheme, toasts, toast, dismissToast, findChapter, findMaterial, findSource],
  );
}

export function ToastHost({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }): ReactNode {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-host" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismiss(t.id)} title="点击关闭">
          {t.message}
        </div>
      ))}
    </div>
  );
}
