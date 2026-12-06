import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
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
  },
  configurable: true,
});

const {
  formatBytesCompact,
  getDiagnosticEntries,
  recordDiagnostic,
} = await import('../src/services/storageGuard.ts');

describe('Storage Guard & Sanitized Local Diagnostics', () => {
  beforeEach(() => {
    store.clear();
  });

  it('redacts Bearer tokens and sk- API keys before saving diagnostic entries', () => {
    recordDiagnostic(
      'error',
      'ai.test',
      'Failed with Authorization: Bearer eyJhbGciOi.secret.token and key sk-proj1234567890abcdef',
    );
    const logs = getDiagnosticEntries();
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0].message, /eyJhbGciOi/);
    assert.doesNotMatch(logs[0].message, /sk-proj123456/);
    assert.match(logs[0].message, /Bearer \[REDACTED\]/);
    assert.match(logs[0].message, /sk-\[REDACTED\]/);
  });

  it('caps diagnostic ring buffer to 60 entries', () => {
    for (let i = 0; i < 80; i++) {
      recordDiagnostic('info', 'loop', `entry-${i}`);
    }
    const logs = getDiagnosticEntries();
    assert.equal(logs.length, 60);
    assert.equal(logs[0].message, 'entry-20');
    assert.equal(logs[59].message, 'entry-79');
  });

  it('formats storage byte sizes cleanly', () => {
    assert.equal(formatBytesCompact(0), '0 B');
    assert.equal(formatBytesCompact(512), '512 B');
    assert.equal(formatBytesCompact(2048), '2.0 KB');
    assert.equal(formatBytesCompact(5.5 * 1024 * 1024), '5.5 MB');
  });
});
