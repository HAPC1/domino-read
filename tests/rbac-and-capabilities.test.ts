import assert from 'node:assert/strict';
import test from 'node:test';
import { DominoCloud } from '../src/lib/domino-cloud.ts';

test('DominoCloud SDK supports register, capabilities, and admin endpoints', async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, method, body });

    if (url.endsWith('/auth/config')) {
      return new Response(
        JSON.stringify({
          register_enabled: true,
          max_users: 50,
          username_min: 3,
          username_max: 24,
          password_min: 8,
          password_max: 128,
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/auth/register')) {
      return new Response(
        JSON.stringify({ token: 'tok_admin', user_id: 'u1', username: 'alice', role: 'admin' }),
        { status: 200 },
      );
    }
    if (url.endsWith('/user/capabilities')) {
      return new Response(
        JSON.stringify({
          user_id: 'u1',
          username: 'alice',
          role: 'admin',
          is_active: true,
          quota: { used_bytes: 0, max_bytes: 0 },
          ai: { daily_limit: 0, daily_used: 0, default_model: 'auto/deepseek-flash', allowed_models: [] },
          features: { is_admin: true, allow_byok: true, allow_eval_lab: true },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/admin/stats')) {
      return new Response(
        JSON.stringify({ total_users: 2, active_users: 2, total_storage_bytes: 1024, total_snapshots: 1, ai_calls_today: 5 }),
        { status: 200 },
      );
    }
    if (url.includes('/admin/users/u2')) {
      return new Response(JSON.stringify({ id: 'u2', is_active: false }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const sdk = new DominoCloud('/api/v1');
    const cfg = await sdk.authConfig();
    assert.equal(cfg.register_enabled, true);

    const reg = await sdk.register('Alice', 'password123');
    assert.equal(reg.username, 'alice');
    assert.equal(sdk.loggedIn, true);

    const caps = await sdk.capabilities();
    assert.equal(caps.features.is_admin, true);

    const stats = await sdk.adminStats();
    assert.equal(stats.total_users, 2);

    const updated = await sdk.adminUpdateUser('u2', { is_active: false });
    assert.equal(updated.is_active, false);

    assert.equal(calls[1].method, 'POST');
    assert.ok(calls[1].body?.includes('"username":"alice"'));
    assert.equal(calls[4].method, 'PATCH');
  } finally {
    globalThis.fetch = origFetch;
  }
});
