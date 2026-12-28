/**
 * DominoRead 云存档 / 云端内置 AI 客户端
 * 依赖：无（原生 fetch / crypto.subtle）。
 */

const DEFAULT_BASE = "/api/v1"; // 同源，不需要域名，service worker 必须放行 /api/
const TOKEN_KEY = "domino.cloud.token";
const DEVICE_KEY = "domino.cloud.device";
const REV_KEY = "domino.cloud.syncedRev";
const LIMITS_KEY = "domino.cloud.limits";

export type CloudLimits = {
  max_book_bytes: number;
  max_snapshot_bytes: number;
  max_user_content_bytes: number;
  ai_max_tokens_cap: number;
};

export const DEFAULT_CLOUD_LIMITS: CloudLimits = {
  max_book_bytes: 50 * 1024 * 1024,
  max_snapshot_bytes: 16 * 1024 * 1024,
  max_user_content_bytes: 5 * 1024 * 1024 * 1024,
  ai_max_tokens_cap: 8192,
};

let cachedLimits: CloudLimits | null = null;

export function getCachedCloudLimits(): CloudLimits {
  if (cachedLimits) return { ...cachedLimits };
  const raw = safeStorageGet(LIMITS_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<CloudLimits>;
      cachedLimits = normalizeCloudLimits(parsed);
      return { ...cachedLimits };
    } catch {
      // fall back to defaults
    }
  }
  return { ...DEFAULT_CLOUD_LIMITS };
}

export function normalizeCloudLimits(raw?: Partial<CloudLimits> | null): CloudLimits {
  const positive = (v: unknown, fallback: number): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
  return {
    max_book_bytes: positive(raw?.max_book_bytes, DEFAULT_CLOUD_LIMITS.max_book_bytes),
    max_snapshot_bytes: positive(raw?.max_snapshot_bytes, DEFAULT_CLOUD_LIMITS.max_snapshot_bytes),
    max_user_content_bytes: positive(raw?.max_user_content_bytes, DEFAULT_CLOUD_LIMITS.max_user_content_bytes),
    ai_max_tokens_cap: positive(raw?.ai_max_tokens_cap, DEFAULT_CLOUD_LIMITS.ai_max_tokens_cap),
  };
}

export function setCachedCloudLimits(raw?: Partial<CloudLimits> | null): CloudLimits {
  const normalized = normalizeCloudLimits(raw);
  cachedLimits = normalized;
  safeStorageSet(LIMITS_KEY, JSON.stringify(normalized));
  return { ...normalized };
}

const TURN_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function isValidAITurnId(turnId: unknown): turnId is string {
  return typeof turnId === "string" && TURN_ID_RE.test(turnId);
}

export function createAITurnId(prefix = "chat"): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12) || "chat";
  const rand = Math.random().toString(36).slice(2, 10);
  return `${safePrefix}-${Date.now()}-${rand}`.slice(0, 64);
}

const memoryStorage = new Map<string, string>();
let localStorageWritable = true;

function safeStorageGet(key: string): string | null {
  if (!localStorageWritable) {
    return memoryStorage.get(key) ?? null;
  }
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : (memoryStorage.get(key) ?? null);
  } catch {
    localStorageWritable = false;
    return memoryStorage.get(key) ?? null;
  }
}

function safeStorageSet(key: string, value: string): void {
  memoryStorage.set(key, value);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
      localStorageWritable = true;
    }
  } catch {
    // Restricted WebView / private mode / quota-full fallback: read from memoryStorage afterwards
    localStorageWritable = false;
  }
}

function safeStorageRemove(key: string): void {
  memoryStorage.delete(key);
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(key);
  } catch {
    // Restricted WebView / private mode storage fallback
  }
}

/** Pure-TS FIPS 180-4 SHA-256 fallback for non-HTTPS LAN origins where crypto.subtle is unavailable */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexFallback(bytes: Uint8Array): string {
  const len = bytes.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

export type CloudSummary = {
  books?: number;
  puzzles?: number;
  dominoDays?: number;
  notes?: number;
  chars?: number;
  [k: string]: number | undefined;
};

export type CloudMeta = {
  cloud_rev: number;
  device_name: string | null;
  updated_at: number | null; // unix 秒
  summary: CloudSummary | null;
};

export type CloudSnapshot = CloudMeta & { payload: unknown };

export type CloudAIModelOption = { id: string; name: string };

export type CloudAIModelsResponse = {
  default_model: string;
  models: CloudAIModelOption[];
  allowed_models?: string[];
};

export type AuthConfig = {
  register_enabled: boolean;
  max_users: number;
  username_min: number;
  username_max: number;
  password_min: number;
  password_max: number;
  limits?: Partial<CloudLimits>;
};

export type HealthResponse = {
  status: string;
  db?: string;
  version?: string;
};

export type UserCapabilities = {
  user_id: string;
  username: string;
  role: 'admin' | 'user';
  is_active: boolean;
  quota: {
    used_bytes: number;
    max_bytes: number;
  };
  ai: {
    daily_limit: number;
    daily_used: number;
    default_model: string;
    allowed_models: string[];
  };
  features: {
    is_admin: boolean;
    allow_byok: boolean;
    allow_eval_lab: boolean;
  };
};

export type AdminStats = {
  total_users: number;
  active_users: number;
  total_storage_bytes: number;
  total_snapshots: number;
  ai_calls_today: number;
};

export type AdminUserRow = {
  id: string;
  username: string;
  role: 'admin' | 'user';
  is_active: boolean;
  max_content_bytes: number | null;
  ai_daily_limit: number | null;
  used_bytes: number;
  ai_today: number;
  created_at: number;
};

export type AdminSettings = {
  register_enabled: boolean;
  max_users: number;
  default_max_content_bytes: number;
  default_ai_daily_limit: number;
  default_ai_model: string;
  allow_byok: boolean;
  allowed_models: string[];
};

export type AdminAuditLog = {
  id: number;
  admin_id: string;
  admin_name: string;
  action: string;
  target_id: string | null;
  target_name: string | null;
  summary: string;
  created_at: number;
};

export class CloudError extends Error {
  status: number;
  code: string;
  cloud?: CloudMeta; // 409 时带回的云端现状，直接喂给对比弹窗
  extra?: Record<string, unknown>; // 429 的 retry_after_sec、413 的 limit_bytes/used_bytes 等
  constructor(
    status: number,
    code: string,
    message: string,
    cloud?: CloudMeta,
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.cloud = cloud;
    this.extra = extra;
  }
}

/** 设备名：同一台设备每次登录保持一致，用于云端对比弹窗显示 */
export function deviceName(): string {
  let v = safeStorageGet(DEVICE_KEY);
  if (!v) {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const kind = /iPad/.test(ua) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Mac/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : "Web";
    v = `${kind}-${Math.random().toString(36).slice(2, 6)}`;
    safeStorageSet(DEVICE_KEY, v);
  }
  return v;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // 复制一份，避开 Uint8Array<ArrayBufferLike> 与 BufferSource 的类型冲突
  const buf = new Uint8Array(bytes.byteLength);
  buf.set(bytes);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.subtle?.digest === "function") {
    try {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", buf.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      // Fallback below when subtle.digest throws in restricted contexts
    }
  }
  return sha256HexFallback(buf);
}

async function readError(
  res: Response,
): Promise<{ code: string; message: string; cloud?: CloudMeta; extra?: Record<string, unknown> }> {
  try {
    const j = await res.json();
    if (j && typeof j === "object") {
      const { error, cloud, ...extra } = j as Record<string, unknown>;
      const e = (error ?? {}) as { code?: unknown; message?: unknown };
      return {
        code: typeof e.code === "string" && e.code ? e.code : "UNKNOWN",
        message: typeof e.message === "string" && e.message ? e.message : res.statusText,
        cloud: cloud as CloudMeta | undefined,
        extra,
      };
    }
    return { code: "UNKNOWN", message: res.statusText };
  } catch {
    return { code: "UNKNOWN", message: res.statusText };
  }
}

/** 正文的确定性键：任何设备对同一份文本都会算出同一个 book_id，秒传才打得中 */
export function contentKeyForSha(sha: string): string {
  return `sha256:${sha}`;
}

export async function contentKeyFor(text: string): Promise<string> {
  return contentKeyForSha(await sha256Hex(text));
}

/**
 * 本地文件 → 可上传的 UTF-8 文本。
 * 老 TXT 常见 GBK/GB18030：服务端只收 UTF-8，这里先转码并告诉调用方原始编码。
 * 二进制（EPUB/PDF）不要走这个函数。
 */
export function decodeText(bytes: Uint8Array): { text: string; encoding: string; transcoded: boolean } {
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8", transcoded: false };
  } catch {
    // 非 UTF-8：退回 GB18030（GBK 的超集），仍失败就让异常抛给调用方
    const text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
    return { text, encoding: "gb18030", transcoded: true };
  }
}

/**
 * Compresses UTF-8 text into a gzip Uint8Array using native CompressionStream('gzip')
 * (Chrome 80+, Safari 16.4+, Firefox 113+, Node 18+). Returns null if unsupported.
 */
export async function tryGzipCompress(text: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  try {
    const input = new TextEncoder().encode(text);
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

export class DominoCloud {
  base: string;
  private token: string | null;

  constructor(base = DEFAULT_BASE) {
    this.base = base.replace(/\/$/, "");
    this.token = safeStorageGet(TOKEN_KEY);
  }

  get loggedIn(): boolean {
    return !!this.token;
  }

  /** 上次成功同步到的 cloud_rev（本地记账，用于算 expected_cloud_rev） */
  get syncedRev(): number {
    return Number(safeStorageGet(REV_KEY) ?? "0");
  }

  setSyncedRev(rev: number): void {
    safeStorageSet(REV_KEY, String(rev));
  }

  private auth(extra: Record<string, string> = {}): Record<string, string> {
    return this.token ? { ...extra, Authorization: `Bearer ${this.token}` } : extra;
  }

  private async call(path: string, init: RequestInit = {}, expectJson = true) {
    const res = await fetch(this.base + path, { ...init, headers: this.auth(init.headers as Record<string, string>) });
    if (!res.ok) {
      const e = await readError(res);
      // 登录和注销确认密码错误返回的 401 是「凭据不对」，不是「登录态过期」，不能顺手清掉已有 token
      const isCredentialCheck =
        path === "/auth/login" ||
        path === "/user/delete-account" ||
        e.code === "INVALID_CREDENTIALS";
      if (res.status === 401 && !isCredentialCheck) this.clearToken();
      throw new CloudError(res.status, e.code, e.message, e.cloud, e.extra);
    }
    return expectJson ? res.json() : res;
  }

  // ---------------- 账号 ----------------

  private adoptSession(j: { token: string; username: string; user_id: string }): { username: string; user_id: string } {
    this.token = j.token;
    safeStorageSet(TOKEN_KEY, j.token);
    this.setSyncedRev(0); // 新登录：本地还没对齐任何云端版本
    return { username: j.username, user_id: j.user_id };
  }

  async authConfig(): Promise<AuthConfig> {
    const cfg = (await this.call("/auth/config")) as AuthConfig;
    if (cfg && typeof cfg === "object" && cfg.limits) {
      setCachedCloudLimits(cfg.limits);
    }
    return cfg;
  }

  health(): Promise<HealthResponse> {
    return this.call("/health");
  }

  async register(username: string, password: string): Promise<{ username: string; user_id: string; role?: 'admin' | 'user' }> {
    const j = await this.call("/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.trim().toLowerCase(), password: password.trim(), device_name: deviceName() }),
    });
    return this.adoptSession(j);
  }

  async login(username: string, credential: string): Promise<{ username: string; user_id: string; role?: 'admin' | 'user' }> {
    const j = await this.call("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.trim().toLowerCase(), password: credential.trim(), device_name: deviceName() }),
    });
    return this.adoptSession(j);
  }

  logout(): void {
    this.clearToken();
    safeStorageRemove(REV_KEY);
  }

  private clearToken(): void {
    this.token = null;
    safeStorageRemove(TOKEN_KEY);
  }

  // ---------------- 云存档 ----------------

  status(): Promise<CloudMeta> {
    return this.call("/cloud/status");
  }

  /**
   * 只下载，不动 syncedRev。
   *
   * 以前这里下载完就立刻 setSyncedRev —— 如果调用方随后 applySnapshot 失败
   * （配额满、标签页被关），本地还是旧数据但版本号已经对齐云端，
   * 下次同步就会把旧数据静默上传覆盖云端。现在版本号只在写库成功后落。
   */
  async download(): Promise<CloudSnapshot | null> {
    try {
      return await this.call("/cloud/snapshot");
    } catch (e) {
      if (e instanceof CloudError && e.code === "NO_SNAPSHOT") return null;
      throw e;
    }
  }

  /**
   * 下载 + 落库 + 才记账（推荐入口）。
   * 「云端覆盖本地」按钮请用这个，不要自己 download() 再 applySnapshot()。
   */
  async downloadAndApply(
    db: DexieLike,
    opts: { dropOrphanChunks?: boolean } = {},
  ): Promise<CloudSnapshot | null> {
    const snap = await this.download();
    if (!snap) return null;
    await applySnapshot(db, (snap.payload ?? {}) as Record<string, any[]>, opts);
    this.setSyncedRev(snap.cloud_rev);   // 事务成功之后才认这个版本
    return snap;
  }

  /**
   * 上传。版本不符时抛 CloudError('CONFLICT_REV')，e.cloud 里带云端摘要。
   * force=true 才允许无条件覆盖——这是「本地覆盖云端」按钮要走的路径。
   */
  async upload(args: {
    payload: unknown;
    summary: CloudSummary;
    expectedRev: number;
    force?: boolean;
  }): Promise<{ cloud_rev: number; updated_at: number }> {
    const rawJson = JSON.stringify({
      device_name: deviceName(),
      expected_cloud_rev: args.expectedRev,
      force: !!args.force,
      summary: args.summary,
      payload: args.payload,
    });

    let j: { cloud_rev: number; updated_at: number };
    const rawUtf8Bytes = new TextEncoder().encode(rawJson).byteLength;
    const gz = rawUtf8Bytes > 8192 ? await tryGzipCompress(rawJson) : null;
    if (gz && gz.byteLength < rawUtf8Bytes * 0.92) {
      try {
        j = await this.call("/cloud/snapshot", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
          },
          body: new Blob([gz.buffer as ArrayBuffer]),
        });
      } catch (err) {
        // Automatic fallback if backend has not yet been restarted with gzip support
        if (
          err instanceof CloudError &&
          (err.status === 415 || (err.status === 400 && (err.code === "BAD_JSON" || err.code === "BAD_GZIP")))
        ) {
          j = await this.call("/cloud/snapshot", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: rawJson,
          });
        } else {
          throw err;
        }
      }
    } else {
      j = await this.call("/cloud/snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rawJson,
      });
    }
    this.setSyncedRev(j.cloud_rev);
    return j;
  }

  // ---------------- 书本正文 ----------------

  async hasContent(bookId: string, sha: string): Promise<boolean> {
    const res = await fetch(`${this.base}/books/${encodeURIComponent(bookId)}/content?sha256=${sha}`, {
      method: "HEAD",
      headers: this.auth(),
    });
    if (res.status === 401) this.clearToken();
    return res.ok; // 200 已存在 / 404 需上传
  }

  /**
   * 按正文内容上传（推荐入口）：键由内容哈希决定，换设备也能命中秒传。
   * 传 EPUB 前请先用 decodeText 抽出纯文本；二进制会被服务端 415 拒绝。
   */
  async putText(text: string): Promise<{ uploaded: boolean; sha256: string; key: string }> {
    const key = await contentKeyFor(text);
    const r = await this.putContentIfNeeded(key, text);
    return { ...r, key };
  }

  /**
   * 低层接口：bookId 就是 content key。多设备场景请传 contentKeyFor(...) 的结果，
   * 传本地 UUID 会导致每台设备各存一份相同的正文。
   */
  async putContentIfNeeded(bookId: string, text: string): Promise<{ uploaded: boolean; sha256: string }> {
    const sha = await sha256Hex(text);
    if (await this.hasContent(bookId, sha)) return { uploaded: false, sha256: sha };
    const url = `/books/${encodeURIComponent(bookId)}/content`;
    const textUtf8Bytes = new TextEncoder().encode(text).byteLength;
    const gz = textUtf8Bytes > 16384 ? await tryGzipCompress(text) : null;
    if (gz && gz.byteLength < textUtf8Bytes * 0.92) {
      try {
        await this.call(url, {
          method: "PUT",
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Encoding": "gzip",
          },
          body: new Blob([gz.buffer as ArrayBuffer]),
        });
        return { uploaded: true, sha256: sha };
      } catch (err) {
        if (
          !(
            err instanceof CloudError &&
            (err.status === 415 || (err.status === 400 && (err.code === "INVALID_ENCODING" || err.code === "BAD_GZIP")))
          )
        ) {
          throw err;
        }
      }
    }
    await this.call(url, {
      method: "PUT",
      headers: { "Content-Type": "text/plain; charset=utf-8" },
      body: text,
    });
    return { uploaded: true, sha256: sha };
  }

  async getContent(bookId: string): Promise<{ text: string; sha256: string | null }> {
    const res: Response = await this.call(`/books/${encodeURIComponent(bookId)}/content`, {}, false);
    return { text: await res.text(), sha256: res.headers.get("X-Sha256") };
  }

  async deleteContent(bookId: string): Promise<{ ok: boolean; deleted: number }> {
    return this.call(`/books/${encodeURIComponent(bookId)}/content`, {
      method: "DELETE",
    });
  }

  /**
   * 上传正文并把 contentKey 写回书籍记录（随快照同步）。
   * 新设备不再需要"先读全文算 sha"，直接读 book.contentKey 就能拉正文。
   */
  async attachBookContent(book: { id: string; contentKey?: string }, text: string): Promise<string> {
    const { key } = await this.putText(text);
    book.contentKey = key;
    return key;
  }

  /** 新设备拉正文的唯一入口：只认 book.contentKey */
  async fetchBookText(book: { contentKey?: string }): Promise<string | null> {
    if (!book.contentKey) return null;
    const { text } = await this.getContent(book.contentKey);
    return text;
  }

  // ---------------- 云端内置 AI ----------------

  aiModels(): Promise<CloudAIModelsResponse> {
    return this.call("/ai/models");
  }

  capabilities(): Promise<UserCapabilities> {
    return this.call("/user/capabilities");
  }

  adminStats(): Promise<AdminStats> {
    return this.call("/admin/stats");
  }

  adminListUsers(q = "", limit = 50, offset = 0): Promise<{ total: number; users: AdminUserRow[] }> {
    const params = new URLSearchParams({ q, limit: String(limit), offset: String(offset) });
    return this.call(`/admin/users?${params.toString()}`);
  }

  adminUpdateUser(
    userId: string,
    patch: Partial<{ role: 'admin' | 'user'; is_active: boolean; max_content_bytes: number | null; ai_daily_limit: number | null }>,
  ): Promise<Partial<AdminUserRow>> {
    return this.call(`/admin/users/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  }

  adminResetPassword(userId: string, password: string): Promise<{ ok: boolean }> {
    return this.call(`/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
  }

  adminGetSettings(): Promise<AdminSettings> {
    return this.call("/admin/settings");
  }

  adminPutSettings(patch: Partial<AdminSettings>): Promise<AdminSettings> {
    return this.call("/admin/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  }

  adminAuditLogs(limit = 100): Promise<{ logs: AdminAuditLog[] }> {
    return this.call(`/admin/audit-logs?limit=${encodeURIComponent(String(limit))}`);
  }

  adminDeleteUser(userId: string): Promise<{ ok: boolean; username?: string }> {
    return this.call(`/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
  }

  deleteMyAccount(password: string): Promise<{ ok: boolean }> {
    return this.call("/user/delete-account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
  }

  /**
   * v1.8.1：订阅云端存档版本变化（SSE）。
   * 用 fetch 而非 EventSource —— 需要携带 Authorization 头。
   * 调用方负责在断开/异常后重连；signal 用于停止。
   */
  async subscribeCloudEvents(opts: {
    signal: AbortSignal;
    onEvent: (ev: {
      type: string;
      cloud_rev?: number;
      device_name?: string | null;
      updated_at?: number | null;
    }) => void;
  }): Promise<void> {
    const res = await fetch(this.base + "/cloud/events", {
      method: "GET",
      headers: this.auth({ Accept: "text/event-stream" }),
      signal: opts.signal,
    });
    if (!res.ok || !res.body) {
      if (res.status === 401) this.clearToken();
      const e = await readError(res);
      throw new CloudError(res.status, e.code, e.message);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const processLine = (line: string) => {
      const l = line.trim();
      if (!l || l.startsWith(":")) return; // 心跳 / 空行
      if (!l.startsWith("data:")) return;
      const data = l.slice(5).trim();
      if (!data) return;
      try {
        const ev = JSON.parse(data);
        if (ev && typeof ev === "object") opts.onEvent(ev);
      } catch {
        // 半截帧/非 JSON 行直接跳过，不打断长连接
      }
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          processLine(line);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split("\n")) processLine(line);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
  }

  /**
   * 没配 BYOK 时走这里。SSE 格式与 OpenAI 兼容（只有 delta.content），
   * 现有解析器可以复用；注意会收到 `: ping` 心跳行，忽略即可。
   */
  async chat(
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    opts: { maxTokens?: number; model?: string; turnId?: string; onDelta?: (chunk: string) => void; signal?: AbortSignal } = {},
  ): Promise<string> {
    const limits = getCachedCloudLimits();
    const requestedMax = opts.maxTokens ?? 2048;
    const reqBody: Record<string, unknown> = {
      messages,
      stream: true,
      max_tokens: Math.min(requestedMax, limits.ai_max_tokens_cap),
    };
    if (opts.model?.trim()) {
      reqBody.model = opts.model.trim();
    }
    if (isValidAITurnId(opts.turnId)) {
      reqBody.turn_id = opts.turnId;
    }
    const res = await fetch(this.base + "/ai/chat", {
      method: "POST",
      headers: this.auth({ "Content-Type": "application/json" }),
      body: JSON.stringify(reqBody),
      signal: opts.signal,
    });
    if (!res.ok || !res.body) {
      if (res.status === 401) this.clearToken();   // 与 call() 保持一致，否则坏 token 会一直重试
      const e = await readError(res);
      throw new CloudError(res.status, e.code, e.message);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let full = "";

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.trim();
      if (!line || line.startsWith(":")) return false; // 心跳
      if (!line.startsWith("data:")) return false;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return true;

      // 半截帧 / 非 JSON 行（代理截断、心跳混排）直接跳过，不能打断整条流
      let obj: any;
      try {
        obj = JSON.parse(data);
      } catch {
        return false;
      }
      if (obj?.error) throw new CloudError(502, obj.error.code ?? "AI_UPSTREAM", obj.error.message ?? "AI 异常");
      const delta = obj.choices?.[0]?.delta?.content;
      if (delta) {
        full += delta;
        opts.onDelta?.(delta);
      }
      return false;
    };

    let finished = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          finished = true;
          buffer += decoder.decode();
          if (buffer.trim()) {
            for (const tailLine of buffer.split("\n")) {
              if (processLine(tailLine)) return full;
            }
          }
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        let idx: number;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (processLine(line)) return full;
        }
      }
      return full;
    } finally {
      if (!finished) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors on closed stream
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // already released
      }
    }
  }
}

// ---------------- 快照构建（与 Dexie 表对应） ----------------

export const SNAPSHOT_SCHEMA_VERSION = 2;

/** 唯一权威快照表清单（含画布三表 + 独立划线表；bookChunks 为本地检索索引，不同步） */
export const SNAPSHOT_TABLES = [
  "books",
  "readingPlans",
  "dominoTiles",
  "dailyThoughtSnapshots",
  "highlights",
  "puzzles",
  "userMemories",
  "canvasNodes",
  "canvasEdges",
  "canvasStrokes",
] as const;

export type SnapshotTableName = (typeof SNAPSHOT_TABLES)[number];

export type DexieLike = {
  [table: string]: any;
  /** Dexie: db.transaction("rw", tableA, tableB, ..., fn) */
  transaction?(mode: "r" | "rw", ...args: any[]): Promise<any>;
};

export type SnapshotPayload = Record<string, unknown> & {
  schemaVersion?: number;
  settings?: {
    readingSkills?: unknown[];
    dailyGoal?: number;
  };
};

/** 唯一权威摘要计算口径（供本地快照、上传、冲突弹窗共同复用） */
export function summarizeSnapshot(tables: {
  books?: any[];
  readingPlans?: any[];
  dominoTiles?: any[];
  puzzles?: any[];
}): CloudSummary {
  const allBooks = Array.isArray(tables.books) ? tables.books : [];
  const allPlans = Array.isArray(tables.readingPlans) ? tables.readingPlans : [];
  const allTiles = Array.isArray(tables.dominoTiles) ? tables.dominoTiles : [];
  const allPuzzles = Array.isArray(tables.puzzles) ? tables.puzzles : [];

  const activeBooks = allBooks.filter((b) => b && !b.deletedAt);
  const activePuzzles = allPuzzles.filter((p) => p && !p.deletedAt);
  const validPlanIds = new Set(allPlans.filter((p) => p && !p.deletedAt).map((p) => p.id));
  const completedStatuses = new Set(["lit", "sealed", "rest"]);
  const hasPlans = allPlans.length > 0;
  const days = new Set(
    allTiles
      .filter(
        (t) =>
          t &&
          (!hasPlans || validPlanIds.has(t.planId)) &&
          (!t.status || completedStatuses.has(t.status)) &&
          typeof t.dateKey === "string" &&
          t.dateKey.length > 0,
      )
      .map((t) => t.dateKey),
  );
  const chars = activeBooks.reduce(
    (sum, b) => sum + (typeof b.totalChars === "number" ? b.totalChars : 0),
    0,
  );
  const notes = activePuzzles.filter((p) =>
    Boolean(
      (typeof p.aiSummary === "string" && p.aiSummary.trim()) ||
        (typeof p.userAnchorQuote === "string" && p.userAnchorQuote.trim()) ||
        (Array.isArray(p.insights) && p.insights.length > 0),
    ),
  ).length;

  return {
    books: activeBooks.length,
    puzzles: activePuzzles.length,
    dominoDays: days.size,
    notes,
    chars,
  };
}

/** 从本地库拼出 payload + 摘要（摘要给对比弹窗秒开用） */
export async function buildSnapshot(db: DexieLike): Promise<{ payload: SnapshotPayload; summary: CloudSummary }> {
  const payload: SnapshotPayload = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
  for (const t of SNAPSHOT_TABLES) {
    if (db[t]) payload[t] = await db[t].toArray();
  }
  const summary = summarizeSnapshot({
    books: payload.books as any[],
    readingPlans: payload.readingPlans as any[],
    dominoTiles: payload.dominoTiles as any[],
    puzzles: payload.puzzles as any[],
  });

  return { payload, summary };
}

const HEAVY_FIELDS = ["cover", "coverUrl", "coverDataUrl", "thumbnail", "thumbnailUrl", "image"];

/**
 * 大字段瘦身：books 里的原始 Base64 封面**默认无条件剔除**，
 * 上限从服务端 `/auth/config.limits.max_snapshot_bytes` 统一读取。
 */
export function slimPayload(
  payload: Record<string, any>,
  maxBytes = getCachedCloudLimits().max_snapshot_bytes,
): { payload: Record<string, any>; stripped: string[]; bytes: number; overBudget: boolean } {
  const size = () => new TextEncoder().encode(JSON.stringify(payload)).length;
  const stripped: string[] = [];

  for (const b of (payload.books as any[]) ?? []) {
    for (const f of HEAVY_FIELDS) {
      const v = b?.[f];
      if (typeof v === "string" && v.startsWith("data:") && v.length > 2048) {
        delete b[f];
        stripped.push(String(b.id ?? "?") + ":" + f);
      }
    }
  }

  const bytes = size();
  return { payload, stripped, bytes, overBudget: bytes > maxBytes };
}

/**
 * 云端 → 本地：整体覆盖。
 *
 * 必须在一个读写事务里做完（Dexie: db.transaction("rw", ...)）：
 * 原来循环 clear()+bulkPut()，中途抛错会把本地库清成半空，比不同步更糟。
 * 同时清掉不在新 books 列表里的孤儿 bookChunks —— 否则删掉的书会留下正文垃圾。
 * 没带某个表的 payload 会跳过该表（不清空），避免旧快照把新表洗掉。
 */
export async function applySnapshot(
  db: DexieLike,
  payload: Record<string, any[]>,
  opts: { dropOrphanChunks?: boolean } = {},
): Promise<void> {
  const tables = SNAPSHOT_TABLES.filter((t) => db[t]);

  const run = async () => {
    for (const t of tables) {
      const rows = payload?.[t];
      if (!Array.isArray(rows)) continue;
      await db[t].clear?.();
      if (rows.length && db[t].bulkPut) await db[t].bulkPut(rows);
    }

    if (opts.dropOrphanChunks === false || !db.bookChunks) return;
    // 快照里没有 books 列表时绝不能当成"一本书都不剩"——
    // 否则会把本地所有 bookChunks 当孤儿删光（老快照 / 部分损坏的快照）
    if (!Array.isArray(payload?.books)) return;
    const books = payload.books as any[];
    const keep = new Set<string>(books.map((b) => String(b?.id)).filter(Boolean));
    const chunks: any[] = await db.bookChunks.toArray();
    const orphans = chunks.filter((c: any) => c?.bookId && !keep.has(String(c.bookId)));
    if (!orphans.length) return;

    if (db.bookChunks.bulkDelete) {
      await db.bookChunks.bulkDelete(orphans.map((c: any) => c.id).filter((id: any) => id !== undefined));
    } else if (db.bookChunks.filter) {
      await db.bookChunks.filter((c: any) => !keep.has(String(c?.bookId))).delete();
    }
  };

  if (typeof db.transaction === "function") {
    const deps: any[] = tables.map((t) => db[t]);
    if (db.bookChunks) deps.push(db.bookChunks);
    return db.transaction("rw", ...deps, run);
  }
  return run();   // 非 Dexie 环境（测试/内存库）退化执行
}

export const cloud = new DominoCloud();
