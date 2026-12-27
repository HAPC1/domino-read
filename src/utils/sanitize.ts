import type { ReadingSkill } from '../types/domino';

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Validates and normalizes an inline raster image data URL.
 * Rejects SVG (`image/svg+xml`), external `http(s):` URLs, `javascript:` URLs,
 * and malformed CSS-injection strings.
 */
export function sanitizeImageDataUrl(
  value: unknown,
  maxLength = 8 * 1024 * 1024,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return undefined;
  const match = SAFE_IMAGE_DATA_URL_RE.exec(trimmed);
  if (!match) return undefined;
  const subtype = match[1].toLowerCase();
  const payload = match[2].replace(/\s+/g, '');
  if (!payload) return undefined;
  return `data:image/${subtype};base64,${payload}`;
}

/**
 * Redacts BYOK API keys, bearer tokens, Google API keys, and query-string secrets
 * from error messages, diagnostic logs, and shareable eval reports.
 */
export function redactSecrets(
  raw: string,
  knownSecrets?: Array<string | undefined | null>,
): string {
  if (!raw) return '';
  let text = String(raw);

  if (knownSecrets && knownSecrets.length > 0) {
    for (const secret of knownSecrets) {
      if (typeof secret !== 'string') continue;
      const trimmed = secret.trim();
      if (trimmed.length < 6) continue;
      if (text.includes(trimmed)) {
        text = text.split(trimmed).join('[REDACTED]');
      }
      // Some providers echo a truncated prefix/suffix of the key (e.g. sk-abc...xyz)
      if (trimmed.length >= 12) {
        const prefix = trimmed.slice(0, 8);
        if (text.includes(prefix)) {
          const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          text = text.replace(new RegExp(`${escaped}[^\\s'",;)}\\]\\\\]*`, 'g'), '[REDACTED]');
        }
      }
    }
  }

  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{6,}/g, 'sk-[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{12,}/g, 'AIza[REDACTED]')
    .replace(/([?&](?:api_?key|key|token|access_token|secret)=)[^&\s"'<>]+/gi, '$1[REDACTED]');
}

/**
 * Validates a user-configured BYOK AI Base URL so API keys are never sent over
 * cleartext HTTP to remote hosts or leaked to DominoRead's own same-origin backend.
 */
export function validateAIBaseUrl(
  rawUrl: string,
  currentOrigin?: string,
): { valid: boolean; normalized?: string; reason?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: '请填写模型接口地址（Base URL）' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: '接口地址格式无效，请填写完整的 https:// 地址' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: '接口地址不得包含内嵌账号或密码' };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host === '::1';

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
    return {
      valid: false,
      reason: '出于密钥安全考虑，仅支持 https://（本地调试允许 http://localhost）',
    };
  }

  if (currentOrigin && !isLocalHost) {
    try {
      const originUrl = new URL(currentOrigin);
      if (parsed.origin === originUrl.origin) {
        return {
          valid: false,
          reason: '自定义模型接口不可指向本站同源地址，请填写模型服务商的独立接口',
        };
      }
    } catch {
      // ignore invalid currentOrigin
    }
  }

  const normalized = trimmed.replace(/\/+$/, '');
  return { valid: true, normalized };
}

/**
 * Parses untrusted JSON text while stripping prototype-pollution keys
 * (`__proto__`, `constructor`, `prototype`) at every depth.
 */
export function parseSafeJson<T = unknown>(text: string): T {
  return JSON.parse(text, (key, value) => {
    if (DANGEROUS_KEYS.has(key)) return undefined;
    return value;
  }) as T;
}

/**
 * Recursively strips `__proto__`, `constructor`, and `prototype` own keys from
 * an already-deserialized payload (e.g. cloud snapshot JSON).
 */
export function stripDangerousKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    // Preserve Blob / File / Date / typed arrays untouched
    if (
      (typeof Blob !== 'undefined' && value instanceof Blob) ||
      value instanceof Date ||
      ArrayBuffer.isView(value)
    ) {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      out[k] = stripDangerousKeys(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Validates and sanitizes imported ReadingSkill arrays from backups.
 */
export function sanitizeReadingSkills(raw: unknown): ReadingSkill[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned: ReadingSkill[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 80) : '';
    const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 60) : '';
    const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim().slice(0, 2000) : '';
    if (!id || !name || !prompt || seen.has(id)) continue;
    seen.add(id);
    cleaned.push({
      id,
      name,
      prompt,
      category:
        typeof rec.category === 'string' && rec.category.trim()
          ? rec.category.trim().slice(0, 32)
          : '自定义',
      description:
        typeof rec.description === 'string' && rec.description.trim()
          ? rec.description.trim().slice(0, 200)
          : undefined,
      isBuiltin: Boolean(rec.isBuiltin),
    });
    if (cleaned.length >= 60) break;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function isRecordWithId(row: unknown): row is Record<string, unknown> & { id: string } {
  return Boolean(
    row &&
      typeof row === 'object' &&
      !Array.isArray(row) &&
      typeof (row as Record<string, unknown>).id === 'string' &&
      ((row as Record<string, unknown>).id as string).trim().length > 0,
  );
}
