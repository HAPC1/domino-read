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
  SNAPSHOT_SCHEMA_VERSION,
  SNAPSHOT_TABLES,
  buildSnapshot,
  contentKeyFor,
  createAITurnId,
  decodeText,
  getCachedCloudLimits,
  setCachedCloudLimits,
  slimPayload,
  summarizeSnapshot,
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

  it('caches limits from /auth/config, stamps schemaVersion & unified summary, and sends turn_id & DELETE content (v2.0 contract)', async () => {
    const origFetch = globalThis.fetch;
    try {
      let capturedChatBody: Record<string, unknown> | null = null;
      let deletedPath: string | null = null;

      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/auth/config')) {
          return new Response(
            JSON.stringify({
              register_enabled: true,
              max_users: 100,
              username_min: 3,
              username_max: 24,
              password_min: 8,
              password_max: 128,
              limits: {
                max_book_bytes: 20 * 1024 * 1024,
                max_snapshot_bytes: 2048,
                max_user_content_bytes: 500 * 1024 * 1024,
                ai_max_tokens_cap: 4096,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (u.endsWith('/ai/chat')) {
          capturedChatBody = JSON.parse(String(init?.body ?? '{}'));
          const sse = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n';
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        if (u.includes('/books/') && init?.method === 'DELETE') {
          deletedPath = u;
          return new Response(JSON.stringify({ ok: true, deleted: 1 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const c = new DominoCloud('/api/v1');
      await c.authConfig();
      const limits = getCachedCloudLimits();
      assert.equal(limits.max_book_bytes, 20 * 1024 * 1024);
      assert.equal(limits.max_snapshot_bytes, 2048);
      assert.equal(limits.ai_max_tokens_cap, 4096);

      // slimPayload defaults to cached max_snapshot_bytes (2048)
      const hugePayload = { books: [{ id: 'b1', title: 'X'.repeat(3000) }] };
      assert.equal(slimPayload(hugePayload).overBudget, true);

      // Reset to defaults for clean state
      setCachedCloudLimits(null);

      // buildSnapshot emits schemaVersion=2, all 10 SNAPSHOT_TABLES, and unified summarizeSnapshot metrics
      const fakeDb: Record<string, { toArray: () => Promise<unknown[]> }> = {};
      for (const t of SNAPSHOT_TABLES) {
        fakeDb[t] = { toArray: async () => [] };
      }
      fakeDb.books = {
        toArray: async () => [
          { id: 'b1', totalChars: 12345, deletedAt: null },
          { id: 'b_del', totalChars: 99999, deletedAt: 1000 },
        ],
      };
      fakeDb.puzzles = {
        toArray: async () => [
          { id: 'p1', aiSummary: '好观点', deletedAt: null },
          { id: 'p_del', aiSummary: '已删除', deletedAt: 1000 },
        ],
      };
      const built = await buildSnapshot(fakeDb);
      assert.equal(built.payload.schemaVersion, SNAPSHOT_SCHEMA_VERSION);
      assert.equal(built.summary.books, 1);
      assert.equal(built.summary.chars, 12345);
      assert.equal(built.summary.puzzles, 1);
      assert.equal(built.summary.notes, 1);
      assert.deepEqual(
        built.summary,
        summarizeSnapshot({
          books: built.payload.books as unknown[],
          puzzles: built.payload.puzzles as unknown[],
          readingPlans: [],
          dominoTiles: [],
        }),
      );

      // chat() attaches valid turn_id and clamps max_tokens to server cap
      const turnId = createAITurnId('chat');
      const reply = await c.chat([{ role: 'user', content: 'hi' }], {
        turnId,
        maxTokens: 99999,
      });
      assert.equal(reply, '你好');
      assert.equal((capturedChatBody as Record<string, unknown> | null)?.turn_id, turnId);

      // deleteContent() calls DELETE /books/{id}/content
      const delRes = await c.deleteContent('sha256:abc');
      assert.equal(delRes.ok, true);
      assert.ok(deletedPath?.includes('/books/sha256%3Aabc/content'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
