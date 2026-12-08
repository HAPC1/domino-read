import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  DominoCloud,
  sha256HexFallback,
} from '../src/lib/domino-cloud.ts';
import { withCloudSyncLock } from '../src/services/storageGuard.ts';
import {
  parseSafeJson,
  redactSecrets,
  sanitizeImageDataUrl,
  sanitizeReadingSkills,
  stripDangerousKeys,
  validateAIBaseUrl,
} from '../src/utils/sanitize.ts';

describe('Security & Sanitization regression tests', () => {
  it('sanitizeImageDataUrl allows valid raster base64 data URLs and blocks SVG / external / CSS breakouts', () => {
    const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    assert.equal(sanitizeImageDataUrl(validPng), validPng);

    // Reject SVG XSS
    assert.equal(
      sanitizeImageDataUrl('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+'),
      undefined,
    );
    // Reject external tracking URLs
    assert.equal(sanitizeImageDataUrl('https://evil.example/tracker.png'), undefined);
    // Reject javascript: and CSS url() breakout attempts
    assert.equal(sanitizeImageDataUrl('javascript:alert(1)'), undefined);
    assert.equal(
      sanitizeImageDataUrl('data:image/png;base64,AAAA);background:url(https://evil.test)'),
      undefined,
    );
  });

  it('redactSecrets strips BYOK keys, bearer tokens, Google keys, and query-string secrets', () => {
    const myKey = 'sk-proj-superSecretKey99887766';
    const raw = `401 Incorrect API key provided: ${myKey}; Authorization: Bearer tok_abc123.def; ?api_key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWx`;
    const cleaned = redactSecrets(raw, [myKey]);
    assert.ok(!cleaned.includes(myKey));
    assert.ok(!cleaned.includes('superSecretKey'));
    assert.ok(!cleaned.includes('tok_abc123'));
    assert.ok(!cleaned.includes('AIzaSyAbCdEf'));
    assert.ok(cleaned.includes('[REDACTED]'));
  });

  it('validateAIBaseUrl enforces https (or localhost http) and blocks same-origin / cleartext / credentials', () => {
    assert.equal(validateAIBaseUrl('https://api.deepseek.com/v1/', 'https://read.hapc.store').valid, true);
    assert.equal(
      validateAIBaseUrl('https://api.deepseek.com/v1/', 'https://read.hapc.store').normalized,
      'https://api.deepseek.com/v1',
    );
    assert.equal(validateAIBaseUrl('http://localhost:11434/v1', 'https://read.hapc.store').valid, true);
    assert.equal(validateAIBaseUrl('http://127.0.0.1:8080/v1', 'https://read.hapc.store').valid, true);

    // Reject cleartext remote HTTP
    assert.equal(validateAIBaseUrl('http://api.example.com/v1', 'https://read.hapc.store').valid, false);
    // Reject relative path
    assert.equal(validateAIBaseUrl('/api/v1', 'https://read.hapc.store').valid, false);
    // Reject same-origin DominoRead backend
    assert.equal(validateAIBaseUrl('https://read.hapc.store/api/v1', 'https://read.hapc.store').valid, false);
    // Reject embedded credentials
    assert.equal(validateAIBaseUrl('https://user:pass@api.openai.com/v1', 'https://read.hapc.store').valid, false);
  });

  it('parseSafeJson and stripDangerousKeys remove __proto__, constructor, and prototype keys', () => {
    const raw = '{"schemaVersion":6,"__proto__":{"polluted":true},"nested":{"constructor":{"x":1},"ok":42}}';
    const parsed = parseSafeJson<Record<string, unknown>>(raw);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), false);
    const nested = parsed.nested as Record<string, unknown>;
    assert.equal(Object.prototype.hasOwnProperty.call(nested, 'constructor'), false);
    assert.equal(nested.ok, 42);

    const stripped = stripDangerousKeys({ a: 1, prototype: { bad: true } });
    assert.equal(Object.prototype.hasOwnProperty.call(stripped, 'prototype'), false);
    assert.equal(stripped.a, 1);
  });

  it('sanitizeReadingSkills drops invalid items and preserves valid skills', () => {
    const result = sanitizeReadingSkills([
      null,
      { id: 's1', name: '精读拆解', prompt: '请拆解核心论点', category: '深度' },
      { id: '', name: 'missing-id', prompt: 'x' },
      { id: 's1', name: 'duplicate', prompt: 'dup' },
    ]);
    assert.equal(result?.length, 1);
    assert.equal(result?.[0].id, 's1');
    assert.equal(result?.[0].name, '精读拆解');
  });
});

describe('Cross-platform SHA-256 fallback & SSE stream regression tests', () => {
  it('sha256HexFallback matches Node crypto SHA-256 across empty, ASCII, and multi-block UTF-8 text', () => {
    const samples = [
      '',
      'abc',
      'DominoRead 本地优先精读空间 — 跨设备内容去重测试！'.repeat(50),
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(64),
    ];
    const enc = new TextEncoder();
    for (const s of samples) {
      const expected = createHash('sha256').update(s, 'utf8').digest('hex');
      const actual = sha256HexFallback(enc.encode(s));
      assert.equal(actual, expected, `SHA-256 mismatch for length ${s.length}`);
    }
  });

  it('DominoCloud.chat flushes trailing SSE chunk without trailing newline and releases reader lock', async () => {
    const origFetch = globalThis.fetch;
    let releaseCount = 0;
    const enc = new TextEncoder();
    const chunks = [
      enc.encode('data: {"choices":[{"delta":{"content":"你好"}}]}\n'),
      // Final chunk has NO trailing newline
      enc.encode('data: {"choices":[{"delta":{"content":"世界"}}]}'),
    ];
    let idx = 0;
    const fakeStream = {
      getReader() {
        return {
          async read() {
            if (idx < chunks.length) {
              return { value: chunks[idx++], done: false };
            }
            return { value: undefined, done: true };
          },
          releaseLock() {
            releaseCount += 1;
          },
        };
      },
    };

    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        body: fakeStream,
      }) as unknown as Response) as typeof fetch;

    try {
      const c = new DominoCloud('https://example.test/api/v1');
      const deltas: string[] = [];
      const text = await c.chat([{ role: 'user', content: 'hi' }], {
        onDelta: (d) => deltas.push(d),
      });
      assert.equal(text, '你好世界');
      assert.deepEqual(deltas, ['你好', '世界']);
      assert.equal(releaseCount, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('withCloudSyncLock single-execution-on-error invariant', () => {
  it('never re-executes task() when task() throws inside real Web Locks callback', async () => {
    let invocations = 0;
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          async request<R>(
            name: string,
            _opts: { ifAvailable?: boolean },
            cb: (lock: unknown | null) => Promise<R> | R,
          ): Promise<R> {
            return await cb({ name });
          },
        },
      },
    });

    try {
      await assert.rejects(
        () =>
          withCloudSyncLock(async () => {
            invocations += 1;
            throw new Error('409 CONFLICT_REV');
          }),
        /409 CONFLICT_REV/,
      );
      assert.equal(invocations, 1, 'task() must execute exactly once even when it throws');
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: origNav,
      });
    }
  });
});
