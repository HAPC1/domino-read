/**
 * 分包（chunk）加载失败的自愈逻辑。
 *
 * 场景：发版后旧页面仍在请求旧哈希 chunk（服务端已对缺失的 /assets/* 回 404），
 * 或 iOS 弱网把动态 import 掐断。浏览器会报其中一种：
 *   - Failed to fetch dynamically imported module
 *   - Importing a module script failed.（iOS Safari）
 *   - 'text/html' is not a valid JavaScript MIME type（旧配置 SPA 回退的产物）
 *   - Unable to preload CSS for ...
 * 正确处置只有一个：刷新页面拿新的 index.html。
 *
 * 两条防线：
 *  1) reload 有次数上限（sessionStorage 记 3 次），真实网络故障时不会无限刷新；
 *  2) 由 Service Worker 接管触发的刷新「延迟到页面切到后台」再执行，
 *     避免打断正在输入的内容或正在进行的 AI 流式回答。
 */

const COUNT_KEY = 'domino:chunk-reloads';
const MAX_RELOADS = 3;

export function isChunkLoadError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const msg = raw.toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('failed to load module script') ||
    msg.includes('valid javascript mime type') ||
    msg.includes('unable to preload')
  );
}

function readCount(): number {
  try {
    return Number(window.sessionStorage.getItem(COUNT_KEY) || 0);
  } catch {
    return MAX_RELOADS; // 存储不可用（隐私模式）：不自动刷新，交给错误边界的手动按钮
  }
}

function bumpCount(): number {
  const next = readCount() + 1;
  try {
    window.sessionStorage.setItem(COUNT_KEY, String(next));
  } catch {
    /* ignore */
  }
  return next;
}

export interface ReloadOptions {
  /** true = 页面可见时先不动，等切到后台再刷（用于 SW 接管这种「不急」的更新） */
  deferUntilHidden?: boolean;
}

export function reloadForNewBuild(reason: string, options: ReloadOptions = {}): boolean {
  if (typeof window === 'undefined') return false;

  if (options.deferUntilHidden && document.visibilityState === 'visible') {
    console.info('[update] 新版本已就绪，切到后台时刷新:', reason);
    window.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') window.location.reload();
      },
      { once: true },
    );
    return true;
  }

  if (readCount() >= MAX_RELOADS) {
    console.warn('[update] 已自动刷新 %d 次仍失败，交给界面处理: %s', MAX_RELOADS, reason);
    return false;
  }
  bumpCount();
  console.warn('[update] 检测到过期构建，刷新:', reason);
  window.location.reload();
  return true;
}

/**
 * 包一层动态 import：先等 250ms 重试一次（iOS 上被打断的 import 第二次常成功），
 * 仍失败且属于 chunk 错误就自动刷新换新版本。
 */
export function importWithRecovery<T>(loader: () => Promise<T>): Promise<T> {
  return loader().catch((firstError) => {
    if (!isChunkLoadError(firstError)) throw firstError;
    return new Promise<T>((resolve, reject) => {
      window.setTimeout(() => {
        loader().then(resolve, (secondError) => {
          if (isChunkLoadError(secondError) && reloadForNewBuild(String(secondError))) {
            return; // 页面即将刷新，不再向上抛
          }
          reject(secondError);
        });
      }, 250);
    });
  });
}
