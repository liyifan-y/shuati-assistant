import { useEffect } from 'react';
import { AppContext, ToastHost, useAppState, type ViewKey } from './AppContext';
import CatalogPage from '../features/catalog/CatalogPage';
import ParsePage from '../features/parse/ParsePage';
import ReviewPage from '../features/review/ReviewPage';
import PracticePage from '../features/practice/PracticePage';
import StatsPage from '../features/practice/StatsPage';
import SettingsPage from '../features/settings/SettingsPage';

const NAV_ITEMS: { key: ViewKey; label: string; hint: string }[] = [
  { key: 'catalog', label: '题库', hint: '平台 / 科目 / 资料 / 章节' },
  { key: 'parse', label: 'AI 解析', hint: '分块拆题与费用进度' },
  { key: 'review', label: '校对台', hint: '对照原页校对入库' },
  { key: 'practice', label: '刷题', hint: '章节 / 错题 / 标记' },
  { key: 'stats', label: '统计', hint: '正确率与错题分布' },
  { key: 'settings', label: '设置', hint: '模型、Key、备份' },
];

export default function App() {
  const state = useAppState();
  const { reloadTree, view, setView } = state;

  useEffect(() => {
    void reloadTree();
  }, [reloadTree]);

  return (
    <AppContext.Provider value={state}>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-logo">CPA</div>
            <div>
              <div className="brand-title">本地刷题</div>
              <div className="brand-sub">纯本地 · 离线可用</div>
            </div>
          </div>
          <nav className="nav" aria-label="主导航">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`nav-item ${view === item.key ? 'active' : ''}`}
                onClick={() => setView(item.key)}
                title={item.hint}
              >
                <span className="nav-label">{item.label}</span>
                <span className="nav-hint">{item.hint}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-foot">
            <div>数据全部保存在本机</div>
            <div>断网可用（AI 解析除外）</div>
          </div>
        </aside>
        <main className="main-pane">
          {state.treeError && view !== 'settings' && (
            <div className="banner banner-error">
              读取本地题库失败：{state.treeError}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reloadTree()}>
                重试
              </button>
            </div>
          )}
          {view === 'catalog' && <CatalogPage />}
          {view === 'parse' && <ParsePage />}
          {view === 'review' && <ReviewPage />}
          {view === 'practice' && <PracticePage />}
          {view === 'stats' && <StatsPage />}
          {view === 'settings' && <SettingsPage />}
          <ToastHost toasts={state.toasts} dismiss={state.dismissToast} />
        </main>
      </div>
    </AppContext.Provider>
  );
}
