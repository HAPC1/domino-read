import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  mapAuthError,
  validatePassword,
  validateUsername,
} from '../src/lib/authHelpers.ts';
import { CloudError } from '../src/lib/domino-cloud.ts';

describe('Auth form helpers (v1.5.0)', () => {
  it('validates username against the server-provided limits', () => {
    const cfg = { username_min: 3, username_max: 8 };
    assert.equal(validateUsername('', cfg), '请输入用户名');
    assert.equal(validateUsername('ab', cfg), '用户名至少 3 位');
    assert.equal(validateUsername('abcdefghi', cfg), '用户名最多 8 位');
    assert.equal(validateUsername('-bad', cfg), '用户名只能包含字母、数字和 _ . -，且以字母或数字开头');
    assert.equal(validateUsername('a.b-c_1', cfg), null);
  });

  it('validates password length with the 8–128 contract', () => {
    assert.equal(validatePassword('', null), '请输入密码');
    assert.equal(validatePassword('short', null), '密码至少 8 位');
    assert.equal(validatePassword('x'.repeat(129), null), '密码最多 128 位');
    assert.equal(validatePassword('password123', null), null);
  });

  it('maps backend auth error codes to actionable Chinese messages', () => {
    assert.equal(
      mapAuthError(new CloudError(401, 'INVALID_CREDENTIALS', 'x'), 'login'),
      '用户名或密码不正确',
    );
    assert.equal(
      mapAuthError(new CloudError(409, 'USERNAME_TAKEN', 'x'), 'register'),
      '该用户名已被使用，换一个试试',
    );
    assert.equal(
      mapAuthError(new CloudError(403, 'REGISTER_FULL', 'x', undefined, { max_users: 50 }), 'register'),
      '注册名额已满，暂时无法注册新账号',
    );
    const rateLimited = mapAuthError(
      new CloudError(429, 'AUTH_RATE_LIMITED', 'x', undefined, { retry_after_sec: 42 }),
      'login',
    );
    assert.match(rateLimited, /42 秒/);
    assert.equal(mapAuthError(new Error('offline'), 'login'), '登录失败，请检查网络后重试');
  });
});
