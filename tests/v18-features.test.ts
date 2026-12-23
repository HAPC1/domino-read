import assert from 'node:assert/strict';
import test from 'node:test';
import { DominoCloud } from '../src/lib/domino-cloud.ts';

test('DominoCloud SDK v1.8: audit logs, delete user, self-delete account', async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, method, body });

    if (url.endsWith('/auth/login')) {
      return new Response(
        JSON.stringify({ token: 'tok_user', user_id: 'u2', username: 'bob' }),
        { status: 200 },
      );
    }
    if (url.endsWith('/user/capabilities')) {
      return new Response(
        JSON.stringify({
          user_id: 'u2',
          username: 'bob',
          role: 'user',
          is_active: true,
          quota: { used_bytes: 0, max_bytes: 0 },
          ai: {
            daily_limit: 40,
            daily_used: 3,
            default_model: 'auto/deepseek-flash',
            allowed_models: ['auto/deepseek-flash', 'auto/glm', 'auto/kimi'],
          },
          features: { is_admin: false, allow_byok: false, allow_eval_lab: false },
        }),
        { status: 200 },
      );
    }
    if (url.includes('/admin/audit-logs')) {
      return new Response(
        JSON.stringify({
          logs: [
            {
              id: 1,
              admin_id: 'u1',
              admin_name: 'alice',
              action: 'update_user',
              target_id: 'u2',
              target_name: 'bob',
              summary: '更新用户 bob：存储配额 null → 123',
              created_at: 1798000000,
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/admin/users/u2') && method === 'DELETE') {
      return new Response(JSON.stringify({ ok: true, username: 'bob' }), { status: 200 });
    }
    if (url.endsWith('/user/delete-account')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const sdk = new DominoCloud('/api/v1');
    await sdk.login('bob', 'password123');

    const caps = await sdk.capabilities();
    assert.deepEqual(caps.ai.allowed_models, ['auto/deepseek-flash', 'auto/glm', 'auto/kimi']);
    assert.equal(caps.ai.daily_limit - caps.ai.daily_used, 37);

    const audit = await sdk.adminAuditLogs(100);
    assert.equal(audit.logs.length, 1);
    assert.equal(audit.logs[0].action, 'update_user');
    assert.ok(calls.some((c) => c.url.includes('/admin/audit-logs?limit=100') && c.method === 'GET'));

    const del = await sdk.adminDeleteUser('u2');
    assert.equal(del.ok, true);
    assert.ok(calls.some((c) => c.url.endsWith('/admin/users/u2') && c.method === 'DELETE'));

    const self = await sdk.deleteMyAccount('password123');
    assert.equal(self.ok, true);
    const selfCall = calls.find((c) => c.url.endsWith('/user/delete-account'));
    assert.equal(selfCall?.method, 'POST');
    assert.ok(selfCall?.body?.includes('"password":"password123"'));
  } finally {
    globalThis.fetch = origFetch;
  }
});
