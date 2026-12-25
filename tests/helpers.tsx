import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { AppContext, emptyCatalogTreeUi, findChapterInTree, findMaterialInTree, type AppContextValue, type CatalogTreeUi } from '../src/app/AppContext';
import type { CatalogueTree, ChapterNode, MaterialNode } from '../src/shared/contracts/domain';

export function sampleTree(): CatalogueTree {
  return {
    disciplines: [
      {
        id: 'd1',
        name: '注册会计师',
        sortIndex: 0,
        platforms: [
          {
            id: 'p1',
            disciplineId: 'd1',
            name: '斯尔',
            sortIndex: 0,
            subjects: [
              {
                id: 's1',
                platformId: 'p1',
                name: '会计',
                sortIndex: 0,
                materials: [
                  {
                    id: 'm1',
                    platformId: 'p1',
                    subjectId: 's1',
                    name: '打好基础',
                    sortIndex: 0,
                    createdAt: '2026-12-20T00:00:00.000Z',
                    updatedAt: '2026-12-20T00:00:00.000Z',
                    sources: [
                      {
                        id: 'src1',
                        materialId: 'm1',
                        role: 'question',
                        fileName: '题目册.pdf',
                        sha256: 'abcdef0123456789abcdef0123456789',
                        byteSize: 102400,
                        pageCount: 4,
                        documentType: 'text',
                        encrypted: false,
                        createdAt: '2026-12-20T00:00:00.000Z',
                        preflight: null,
                      },
                    ],
                    chapters: [
                      {
                        id: 'ch1',
                        materialId: 'm1',
                        title: '第一章 会计概述',
                        pageStart: 2,
                        pageEnd: 3,
                        sortIndex: 0,
                        questionCount: 3,
                        confirmedCount: 2,
                        pendingCount: 1,
                        flaggedCount: 0,
                        jobCount: 1,
                      },
                    ],
                  },
                ],
              },
              { id: 's2', platformId: 'p1', name: '审计', sortIndex: 1, materials: [] },
              { id: 's3', platformId: 'p1', name: '税法', sortIndex: 2, materials: [] },
            ],
          },
          {
            id: 'p2',
            disciplineId: 'd1',
            name: '东奥',
            sortIndex: 1,
            subjects: [
              { id: 's4', platformId: 'p2', name: '会计', sortIndex: 0, materials: [] },
              { id: 's5', platformId: 'p2', name: '审计', sortIndex: 1, materials: [] },
            ],
          },
        ],
      },
      {
        id: 'd2',
        name: '中级会计职称',
        sortIndex: 1,
        platforms: [
          {
            id: 'p3',
            disciplineId: 'd2',
            name: '斯尔',
            sortIndex: 0,
            subjects: [{ id: 's6', platformId: 'p3', name: '中级会计实务', sortIndex: 0, materials: [] }],
          },
        ],
      },
    ],
  };
}

/**
 * 测试旧的「默认展开有章节的学科 / 平台」场景用的目录 UI 状态。
 * 真实应用默认全部折叠（emptyCatalogTreeUi）；多数组件测试关注目录里的操作，这里先展开好有章节的分支。
 */
export function expandedCatalogUi(tree: CatalogueTree | null): CatalogTreeUi {
  const ui = emptyCatalogTreeUi();
  if (!tree) return ui;
  for (const d of tree.disciplines) {
    const platformsWithChapters = d.platforms.filter((p) => p.subjects.some((s) => s.materials.some((m) => m.chapters.length > 0)));
    if (platformsWithChapters.length > 0) {
      ui.expandedDisciplines.add(d.id);
      for (const p of platformsWithChapters) ui.expandedPlatforms.add(p.id);
    }
  }
  return ui;
}

export function makeAppValue(tree: CatalogueTree | null = sampleTree(), overrides: Partial<AppContextValue> = {}): AppContextValue {
  const value: AppContextValue = {
    view: 'catalog',
    setView: vi.fn(),
    subjectId: null,
    setSubjectId: vi.fn(),
    chapterId: 'ch1',
    setChapterId: vi.fn(),
    materialId: 'm1',
    setMaterialId: vi.fn(),
    tree,
    treeError: null,
    reloadTree: vi.fn(async () => undefined),
    catalogUi: expandedCatalogUi(tree),
    saveCatalogUi: vi.fn(),
    theme: 'vscode_light',
    setTheme: vi.fn(),
    toasts: [],
    toast: vi.fn(),
    dismissToast: vi.fn(),
    findChapter: (id) => findChapterInTree(tree, id),
    findMaterial: (id) => findMaterialInTree(tree, id),
    findSource: () => null,
    ...overrides,
  };
  return value;
}

export function renderWithApp(ui: ReactElement, value: AppContextValue = makeAppValue()): RenderResult {
  return render(<AppContext.Provider value={value}>{ui}</AppContext.Provider>);
}

export type { ChapterNode, MaterialNode };
