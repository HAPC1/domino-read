import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  mapAuthError,
  validatePasswordRequired,
} from '../src/lib/authHelpers.ts';
import { CloudError } from '../src/lib/domino-cloud.ts';

describe('Auth form helpers (v1.6.0 single-user)', () => {
  it('requires a non-empty password for login', () => {
    assert.equal(validatePasswordRequired(''), '请输入密码');
    assert.equal(validatePasswordRequired('secret'), null);
  });

  it('maps backend auth error codes to actionable Chinese messages', () => {
    assert.equal(
      mapAuthError(new CloudError(401, 'INVALID_CREDENTIALS', 'x')),
      '用户名或密码不正确',
    );
    assert.equal(
      mapAuthError(new CloudError(403, 'REGISTER_DISABLED', 'x')),
      '当前为私人阅读空间，已关闭公开注册',
    );
    const rateLimited = mapAuthError(
      new CloudError(429, 'AUTH_RATE_LIMITED', 'x', undefined, { retry_after_sec: 42 }),
    );
    assert.match(rateLimited, /42 秒/);
    assert.equal(mapAuthError(new Error('offline')), '登录失败，请检查网络后重试');
  });
});
