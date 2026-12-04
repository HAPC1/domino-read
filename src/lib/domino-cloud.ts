/**
 * DominoRead 云存档 / 公共测试 AI 客户端
 * 依赖：无（原生 fetch / crypto.subtle）。TS 直接拷进 src/lib/ 即可。
 *
 * 服务端契约见 https://read.hapc.store/api/v1（本地副本 /opt/domino/README.md）
 */

const DEFAULT_BASE = "/api/v1"; // 同源，不需要域名，service worker 必须放行 /api/
const TOKEN_KEY = "domino.cloud.token";
const DEVICE_KEY = "domino.cloud.device";
const REV_KEY = "domino.cloud.syncedRev";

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

export class CloudError extends Error {
  status: number;
  code: string;
  cloud?: CloudMeta; // 409 时带回的云端现状，直接喂给对比弹窗
  constructor(status: number, code: string, message: string, cloud?: CloudMeta) {
    super(message);
    this.status = status;
    this.code = code;
    this.cloud = cloud;
  }
}

/** 设备名：同一台设备每次登录保持一致，用于云端对比弹窗显示 */
export function deviceName(): string {
  let v = localStorage.getItem(DEVICE_KEY);
  if (!v) {
    const ua = navigator.userAgent;
    const kind = /iPad/.test(ua) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Mac/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : "Web";
    v = `${kind}-${Math.random().toString(36).slice(2, 6)}`;
    localStorage.setItem(DEVICE_KEY, v);
  }
  return v;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // 复制一份，避开 Uint8Array<ArrayBufferLike> 与 BufferSource 的类型冲突
  const buf = new Uint8Array(bytes.byteLength);
  buf.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buf.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function readError(res: Response): Promise<{ code: string; message: string; cloud?: CloudMeta }> {
  try {
    const j = await res.json();
    return { code: j?.error?.code ?? "UNKNOWN", message: j?.error?.message ?? res.statusText, cloud: j?.cloud };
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

export class DominoCloud {
  base: string;
  private token: string | null;

  constructor(base = DEFAULT_BASE) {
    this.base = base.replace(/\/$/, "");
    this.token = localStorage.getItem(TOKEN_KEY);
  }

  get loggedIn(): boolean {
    return !!this.token;
  }

  /** 上次成功同步到的 cloud_rev（本地记账，用于算 expected_cloud_rev） */
  get syncedRev(): number {
    return Number(localStorage.getItem(REV_KEY) ?? "0");
  }

  setSyncedRev(rev: number): void {
    localStorage.setItem(REV_KEY, String(rev));
  }

  private auth(extra: Record<string, string> = {}): Record<string, string> {
    return this.token ? { ...extra, Authorization: `Bearer ${this.token}` } : extra;
  }

  private async call(path: string, init: RequestInit = {}, expectJson = true) {
    const res = await fetch(this.base + path, { ...init, headers: this.auth(init.headers as Record<string, string>) });
    if (!res.ok) {
      const e = await readError(res);
      if (res.status === 401) this.clearToken();
      throw new CloudError(res.status, e.code, e.message, e.cloud);
    }
    return expectJson ? res.json() : res;
  }

  // ---------------- 账号 ----------------

  async login(username: string, inviteCode: string): Promise<{ username: string; user_id: string }> {
    const j = await this.call("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: username.trim().toLowerCase(), invite_code: inviteCode.trim(), device_name: deviceName() }),
    });
    this.token = j.token;
    localStorage.setItem(TOKEN_KEY, j.token);
    this.setSyncedRev(0); // 新登录：本地还没对齐任何云端版本
    return { username: j.username, user_id: j.user_id };
  }

  logout(): void {
    this.clearToken();
    localStorage.removeItem(REV_KEY);
  }

  private clearToken(): void {
    this.token = null;
    localStorage.removeItem(TOKEN_KEY);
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
    const j = await this.call("/cloud/snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_name: deviceName(),
        expected_cloud_rev: args.expectedRev,
        force: !!args.force,
        summary: args.summary,
        payload: args.payload,
      }),
    });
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
    await this.call(`/books/${encodeURIComponent(bookId)}/content`, {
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

  // ---------------- 公共测试 AI ----------------

  /**
   * 没配 BYOK 时走这里。SSE 格式与 OpenAI 兼容（只有 delta.content），
   * 现有解析器可以复用；注意会收到 `: ping` 心跳行，忽略即可。
   */
  async chat(
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    opts: { maxTokens?: number; onDelta?: (chunk: string) => void; signal?: AbortSignal } = {},
  ): Promise<string> {
    const res = await fetch(this.base + "/ai/chat", {
      method: "POST",
      headers: this.auth({ "Content-Type": "application/json" }),
      body: JSON.stringify({ messages, stream: true, max_tokens: opts.maxTokens ?? 2048 }),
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

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line || line.startsWith(":")) continue; // 心跳
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return full;

        // 半截帧 / 非 JSON 行（代理截断、心跳混排）直接跳过，不能打断整条流
        let obj: any;
        try {
          obj = JSON.parse(data);
        } catch {
          continue;
        }
        if (obj?.error) throw new CloudError(502, obj.error.code ?? "AI_UPSTREAM", obj.error.message ?? "AI 异常");
        const delta = obj.choices?.[0]?.delta?.content;
        if (delta) {
          full += delta;
          opts.onDelta?.(delta);
        }
      }
    }
    return full;
  }
}

// ---------------- 快照构建（与 Dexie 表对应） ----------------

/** 不放进 payload 的表：bookChunks 是正文分块，走 content 接口单独传 */
export const SNAPSHOT_TABLES = [
  "books",
  "readingPlans",
  "dominoTiles",
  "dailyThoughtSnapshots",
  "puzzles",
  "userMemories",
] as const;

export type DexieTable = {
  toArray(): Promise<any[]>;
  bulkPut?(rows: any[]): Promise<any>;
  bulkDelete?(keys: any[]): Promise<any>;
  clear?(): Promise<any>;
  filter?(fn: (row: any) => boolean): { delete(): Promise<number> };
};

export type DexieLike = {
  [table: string]: any;
  /** Dexie: db.transaction("rw", tableA, tableB, ..., fn) */
  transaction?(mode: "r" | "rw", ...args: any[]): Promise<any>;
};

/** 从本地库拼出 payload + 摘要（摘要给对比弹窗秒开用） */
export async function buildSnapshot(db: DexieLike): Promise<{ payload: Record<string, unknown[]>; summary: CloudSummary }> {
  const payload: Record<string, unknown[]> = {};
  for (const t of SNAPSHOT_TABLES) {
    if (db[t]) payload[t] = await db[t].toArray();
  }
  const books = (payload.books as any[]) ?? [];
  const puzzles = (payload.puzzles as any[]) ?? [];
  const tiles = (payload.dominoTiles as any[]) ?? [];
  const days = new Set(tiles.map((t) => t.dateKey).filter(Boolean));
  const chars = books.reduce((n, b) => n + (typeof b.charCount === "number" ? b.charCount : 0), 0);

  return {
    payload,
    summary: {
      books: books.length,
      puzzles: puzzles.length,
      dominoDays: days.size,
      notes: puzzles.filter((p) => p?.note || p?.content).length,
      chars,
    },
  };
}

const HEAVY_FIELDS = ["cover", "coverUrl", "coverDataUrl", "thumbnail", "thumbnailUrl", "image"];

/**
 * 大字段瘦身：books 里的 Base64 封面**默认无条件剔除**（不等到逼近 8MB 才删）。
 *
 * 理由：服务端硬限 180MB 内存、快照上限 8MB，封面体积不可控且本来就不需要跨设备同步；
 * 先删再算体积，免得"这次刚好没超"就传上去，下次多两本书就 413。
 */
export function slimPayload(
  payload: Record<string, any[]>,
  maxBytes = 6 * 1024 * 1024,
): { payload: Record<string, any[]>; stripped: string[]; bytes: number; overBudget: boolean } {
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
