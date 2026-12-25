import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './app/App';
import { applyTheme, readCachedTheme } from './app/themes';
import './app/styles.css';

// 首帧渲染前先套用本地缓存的配色方案，避免启动时先闪一下浅色再变深色
applyTheme(readCachedTheme());

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
