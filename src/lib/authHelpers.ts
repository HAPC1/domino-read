import { useEffect, useState } from 'react';
import { cloud, CloudError, type AuthConfig } from './domino-cloud.ts';

/**
 * 登录/注册表单的纯函数与轻量 hooks。
 * 校验上限优先用服务端 /auth/config 返回的值，取不到再退回契约默认值。
 */

export function validateUsername(username: string, cfg?: AuthConfig | null): string | null {
  const min = cfg?.username_min ?? 3;
  const max = cfg?.username_max ?? 24;
  const s = username.trim();
  if (!s) return '请输入用户名';
  if (s.length < min) return `用户名至少 ${min} 位`;
  if (s.length > max) return `用户名最多 ${max} 位`;
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(s)) return '用户名只能包含字母、数字和 _ . -，且以字母或数字开头';
  return null;
}

export function validatePassword(password: string, cfg?: AuthConfig | null): string | null {
  const min = cfg?.password_min ?? 8;
  const max = cfg?.password_max ?? 128;
  if (!password) return '请输入密码';
  if (password.length < min) return `密码至少 ${min} 位`;
  if (password.length > max) return `密码最多 ${max} 位`;
  return null;
}

/** 登录只要非空：老账号的邀请码可能短于新密码规则 */
export function validatePasswordRequired(password: string): string | null {
  return password ? null : '请输入密码';
}

export function mapAuthError(err: unknown, mode: 'login' | 'register'): string {
  if (!(err instanceof CloudError)) {
    return mode === 'register' ? '注册失败，请检查网络后重试' : '登录失败，请检查网络后重试';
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
    case 'REGISTER_FULL':
      return '注册名额已满，暂时无法注册新账号';
    case 'USERNAME_TAKEN':
      return '该用户名已被使用，换一个试试';
    case 'BAD_USERNAME':
      return err.message || '用户名格式不符合要求';
    case 'BAD_PASSWORD':
      return err.message || '密码长度不符合要求';
    case 'AUTH_INVALID':
    case 'AUTH_REQUIRED':
      return '登录状态已失效，请重新登录';
    default:
      return err.message || (mode === 'register' ? '注册失败' : '登录失败');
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

/** 读取 /auth/config；refresh 用于注册名额变化后重新拉取 */
export function useAuthConfig(): { cfg: AuthConfig | null; refresh: () => void } {
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    cloud
      .authConfig()
      .then((next) => {
        if (alive && next && typeof next === 'object') setCfg(next);
      })
      .catch(() => {
        /* 配置拿不到就退回契约默认值，不阻塞登录 */
      });
    return () => {
      alive = false;
    };
  }, [nonce]);
  return { cfg, refresh: () => setNonce((n) => n + 1) };
}
