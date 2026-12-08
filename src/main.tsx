/// <reference types="vite/client" />
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { recordDiagnostic } from './services/storageGuard';
import { isChunkLoadError, reloadForNewBuild } from './utils/chunkRecovery';

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    recordDiagnostic('error', 'window.error', event.message || 'Unhandled runtime error');
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    recordDiagnostic(
      'error',
      'window.rejection',
      reason instanceof Error ? reason.message : String(reason ?? 'Unhandled promise rejection'),
    );
    // 动态 import 失败冒泡成未处理 rejection = 本地跑的是过期构建
    if (isChunkLoadError(reason)) reloadForNewBuild(String(reason));
  });
  // Vite 的 modulepreload 失败会派发这个事件，默认会变成未处理错误
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    recordDiagnostic('warn', 'chunk.preloadError', 'vite preload failed, reloading for new build');
    reloadForNewBuild('vite:preloadError');
  });
}

// Service Worker registration & auto-update lifecycle are managed by vite-plugin-pwa (Workbox).
// Workbox 会 skipWaiting + clientsClaim：新 SW 接管并清掉旧缓存，而页面里还跑着旧构建，
// 之后任何一次懒加载都会失败。这里在「老页面被新 SW 接管」时补一次刷新——但延迟到页面
// 切到后台再刷，避免打断正在输入的内容或正在流式输出的 AI 回答。
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let scheduled = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || scheduled) return;
    scheduled = true;
    reloadForNewBuild('sw:controllerchange', { deferUntilHidden: true });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary scope="DominoRead 主界面">
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
