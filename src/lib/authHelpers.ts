import { useEffect, useState } from 'react';
import { CloudError } from './domino-cloud.ts';

/**
 * 个人云存档登录表单的纯函数与轻量 hooks（v1.6.0 单人模式）。
 */

export function validatePasswordRequired(password: string): string | null {
  return password ? null : '请输入密码';
}

export function mapAuthError(err: unknown): string {
  if (!(err instanceof CloudError)) {
    return '登录失败，请检查网络后重试';
  }
  switch (err.code) {
    case 'INVALID_CREDENTIALS':
      return '用户名或密码不正确';
    case 'AUTH_RATE_LIMITED': {
      const raw = err.extra?.retry_after_sec;
      const sec = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(1, Math.round(raw)) : 60;
      return `尝试过于频繁，请 ${sec} 秒后再试`;
    }
    case 'REGISTER_DISABLED':
      return '当前为私人阅读空间，已关闭公开注册';
    case 'AUTH_INVALID':
    case 'AUTH_REQUIRED':
      return '登录状态已失效，请重新登录';
    default:
      return err.message || '登录失败';
  }
}

/** 429 限流倒计时：返回剩余秒数与启动函数 */
export function useCountdown(): [number, (sec: number) => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = window.setTimeout(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [left]);
  return [left, setLeft];
}
