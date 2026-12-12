import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Lightweight in-memory localStorage mock for Node test environment
const store = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => {
    store.set(k, String(v));
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => {
    store.clear();
  },
};
Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
});

const {
  CloudError,
  DominoCloud,
  contentKeyFor,
  decodeText,
  slimPayload,
} = await import('../src/lib/domino-cloud.ts');

describe('DominoCloud SDK & Sync Contract', () => {
  beforeEach(() => {
    store.clear();
  });

  it('decodes UTF-8 directly and falls back to GB18030 for legacy TXT', () => {
    const utf8Bytes = new TextEncoder().encode('多米诺精读 DominoRead');
    const r1 = decodeText(utf8Bytes);
    assert.equal(r1.text, '多米诺精读 DominoRead');
    assert.equal(r1.encoding, 'utf-8');
    assert.equal(r1.transcoded, false);

    // "测试" in GBK/GB18030: 0xB2 0xE2 0xCA 0xD4
    const gbkBytes = new Uint8Array([0xb2, 0xe2, 0xca, 0xd4]);
    const r2 = decodeText(gbkBytes);
    assert.equal(r2.text, '测试');
    assert.equal(r2.encoding, 'gb18030');
    assert.equal(r2.transcoded, true);
  });

  it('produces deterministic sha256 content keys across devices', async () => {
    const k1 = await contentKeyFor('第一章：专注与思考');
    const k2 = await contentKeyFor('第一章：专注与思考');
    const k3 = await contentKeyFor('第二章：不同内容');
    assert.match(k1, /^sha256:[a-f0-9]{64}$/);
    assert.equal(k1, k2);
    assert.notEqual(k1, k3);
  });

  it('slimPayload strips inline data: book covers to protect cloud snapshot budget', () => {
    const raw = {
      books: [
        {
          id: 'b1',
          title: 'Book One',
          coverDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(2400),
        },
      ],
      puzzles: [],
    };
    const res = slimPayload(raw);
    const books = res.payload.books as Array<Record<string, unknown>>;
    assert.equal(books[0].coverDataUrl, undefined);
    assert.deepEqual(res.stripped, ['b1:coverDataUrl']);
    assert.equal(res.overBudget, false);
  });

  it('resets syncedRev on login, keeps syncedRev untouched on download(), and advances on upload()', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/auth/login')) {
          return new Response(
            JSON.stringify({ token: 'tok_abc', username: 'tester', user_id: 'u1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.endsWith('/cloud/snapshot') && (!init?.method || init.method === 'GET')) {
          return new Response(
            JSON.stringify({
              cloud_rev: 5,
              device_name: 'iPad',
              updated_at: 1700000000,
              summary: { books: 2, puzzles: 10 },
              payload: { books: [{ id: 'b1' }] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.endsWith('/cloud/snapshot') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          if (body.expected_cloud_rev === 0 && !body.force) {
            return new Response(
              JSON.stringify({
                error: { code: 'CONFLICT_REV', message: 'Revision mismatch' },
                cloud: { cloud_rev: 5, device_name: 'iPad', updated_at: 1700000000 },
              }),
              { status: 409, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ cloud_rev: 6, updated_at: 1700000100 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const c = new DominoCloud('/api/v1');
      await c.login('tester', 'invite-123');
      assert.equal(c.loggedIn, true);
      assert.equal(c.syncedRev, 0);

      // download() alone MUST NOT mutate syncedRev (v1.1.2 contract)
      const snap = await c.download();
      assert.equal(snap?.cloud_rev, 5);
      assert.equal(c.syncedRev, 0);

      // 409 conflict MUST throw CloudError with cloud metadata and leave syncedRev unchanged
      await assert.rejects(
        () =>
          c.upload({
            payload: { books: [] },
            summary: { books: 0 },
            expectedRev: 0,
          }),
        (err: unknown) => {
          assert.ok(err instanceof CloudError);
          assert.equal(err.status, 409);
          assert.equal(err.code, 'CONFLICT_REV');
          assert.equal(err.cloud?.cloud_rev, 5);
          return true;
        },
      );
      assert.equal(c.syncedRev, 0);

      // Forced upload advances syncedRev
      const uploaded = await c.upload({
        payload: { books: [] },
        summary: { books: 0 },
        expectedRev: 0,
        force: true,
      });
      assert.equal(uploaded.cloud_rev, 6);
      assert.equal(c.syncedRev, 6);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('downloadAndApply only advances syncedRev after DB transaction succeeds', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            cloud_rev: 9,
            device_name: 'Mac',
            updated_at: 1700000200,
            summary: { books: 1 },
            payload: { books: [{ id: 'book_keep' }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch;

      const c = new DominoCloud('/api/v1');
      c.setSyncedRev(2);

      // Failing DB transaction MUST leave syncedRev at 2
      const failingDb = {
        books: {
          toArray: async () => [],
          clear: async () => {},
          bulkPut: async () => {
            throw new Error('QuotaExceededError');
          },
        },
        transaction: async (...args: unknown[]) => {
          const fn = args[args.length - 1] as () => Promise<void>;
          await fn();
        },
      };
      await assert.rejects(() => c.downloadAndApply(failingDb as never), /QuotaExceededError/);
      assert.equal(c.syncedRev, 2);

      // Succeeding DB transaction commits orphan chunk cleanup and advances syncedRev to 9
      let storedBooks: Array<{ id: string }> = [];
      let storedChunks = [
        { id: 'c1', bookId: 'book_keep' },
        { id: 'c2', bookId: 'book_orphan' },
      ];
      const workingDb = {
        books: {
          toArray: async () => storedBooks,
          clear: async () => {
            storedBooks = [];
          },
          bulkPut: async (rows: Array<{ id: string }>) => {
            storedBooks = rows;
          },
        },
        bookChunks: {
          toArray: async () => storedChunks,
          bulkDelete: async (ids: string[]) => {
            storedChunks = storedChunks.filter((ch) => !ids.includes(ch.id));
          },
          clear: async () => {
            storedChunks = [];
          },
          bulkPut: async () => {},
        },
        transaction: async (...args: unknown[]) => {
          const fn = args[args.length - 1] as () => Promise<void>;
          await fn();
        },
      };

      const applied = await c.downloadAndApply(workingDb as never);
      assert.equal(applied?.cloud_rev, 9);
      assert.equal(c.syncedRev, 9);
      assert.deepEqual(
        storedChunks.map((x) => x.id),
        ['c1'],
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('posts password credential and exposes top-level extra on 429 (v1.5.0 contract)', async () => {
    const origFetch = globalThis.fetch;
    try {
      let loginBody: Record<string, unknown> | null = null;
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/auth/login')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          loginBody = body;
          if (body.password === 'rate-limited') {
            return new Response(
              JSON.stringify({
                error: { code: 'AUTH_RATE_LIMITED', message: '尝试过于频繁' },
                retry_after_sec: 42,
              }),
              { status: 429, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({ token: 'tok', username: body.username, user_id: 'u1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const c = new DominoCloud('/api/v1');
      await c.login('  Alice  ', 'secret123');
      assert.ok(loginBody);
      const sent = loginBody as Record<string, unknown>;
      assert.equal(sent.password, 'secret123');
      assert.equal(sent.invite_code, undefined);
      assert.equal(sent.username, 'alice');

      await assert.rejects(
        () => c.login('alice', 'rate-limited'),
        (err: unknown) => {
          assert.ok(err instanceof CloudError);
          assert.equal(err.status, 429);
          assert.equal(err.extra?.retry_after_sec, 42);
          return true;
        },
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
