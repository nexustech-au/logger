/**
 * Redaction: masks personal data and secrets before anything is logged.
 *
 * Two things are checked:
 *
 * - **Key names.** A value whose key looks sensitive (`password`, `email`,
 *   `cardNumber`, `accessToken` and so on) is masked whatever it contains.
 * - **Patterns in text.** Every string is scanned for email addresses, phone
 *   numbers, card numbers and PEM private keys, whatever its key.
 *
 * JWTs keep their header and a redacted payload, and lose their signature, so
 * they stay readable but can't be replayed. Circular references, very deep
 * objects and very large values are cut short rather than walked.
 *
 * Nothing here mutates its input, and nothing here throws on odd input.
 */

/** Options for {@link redact}. */
export interface RedactOptions {
  /** Extra key names to treat as sensitive, added to {@link DEFAULT_REDACT_KEYS}. */
  keys?: readonly string[];
  /** How deep to walk nested objects before cutting them short. @default 8 */
  maxDepth?: number;
  /** Objects estimated larger than this many bytes are skipped. @default 16384 */
  maxBytes?: number;
  /** Strings longer than this are truncated. @default 8192 */
  maxStringLength?: number;
}

/**
 * Key names treated as sensitive.
 *
 * Names of five letters or more match anywhere in a key, ignoring case and
 * punctuation: `password` matches `userPassword` and `password_hash`. Shorter
 * names, and `token`, match only a whole word, so `pan` matches `pan` and
 * `card_pan` but not `company`, and `token` matches `accessToken` but not
 * `input_tokens`.
 */
export const DEFAULT_REDACT_KEYS: readonly string[] = [
  // Personal information
  "email",
  "phone",
  "mobile",
  "dob",
  "birth",
  "medicare",
  "passport",
  "licen", // licence and license
  "ssn",
  "tfn",
  // Payment cards and accounts
  "pan",
  "cvv",
  "cvc",
  "pin",
  "cardnumber",
  "accountnumber",
  // Secrets
  "password",
  "passwd",
  "passphrase",
  "secret",
  "privatekey",
  "apikey",
  "token",
  "bearer",
  "authorization",
  "cookie",
  "credential",
  "otp",
];

/** Keys that match as whole words even though they are five letters or more. */
const WORD_ONLY = new Set(["token"]);

interface KeyMatcher {
  substrings: string[];
  words: Set<string>;
  cache: Map<string, boolean>;
}

const CACHE_LIMIT = 2000;

function buildMatcher(keys: readonly string[]): KeyMatcher {
  const substrings: string[] = [];
  const words = new Set<string>();
  for (const raw of keys) {
    const key = normalizeKey(raw);
    if (!key) continue;
    if (key.length < 5 || WORD_ONLY.has(key)) words.add(key);
    else substrings.push(key);
  }
  return { substrings, words, cache: new Map() };
}

const DEFAULT_MATCHER = buildMatcher(DEFAULT_REDACT_KEYS);

/** The default keys plus `extra`. */
function keyMatcher(extra?: readonly string[]): KeyMatcher {
  return extra?.length ? buildMatcher([...DEFAULT_REDACT_KEYS, ...extra]) : DEFAULT_MATCHER;
}

function normalizeKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

/** Split `userEmailAddress`, `user_email` or `CVV2` into lower-case words. */
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((word) => word.replace(/\d+$/, ""))
    .filter(Boolean);
}

function matches(key: string, matcher: KeyMatcher): boolean {
  const cached = matcher.cache.get(key);
  if (cached !== undefined) return cached;
  const normalized = normalizeKey(key);
  let result = matcher.substrings.some((s) => normalized.includes(s));
  if (!result && matcher.words.size) {
    result = matcher.words.has(normalized) || keyWords(key).some((w) => matcher.words.has(w));
  }
  if (matcher.cache.size >= CACHE_LIMIT) matcher.cache.clear();
  matcher.cache.set(key, result);
  return result;
}

/** Whether a key name is treated as sensitive. */
export function shouldRedact(key: string, extraKeys?: readonly string[]): boolean {
  return matches(key, keyMatcher(extraKeys));
}

// ---------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------

/**
 * Mask a value by length, keeping just enough to tell values apart.
 *
 * | Length | Kept                         | Example                |
 * | ------ | ---------------------------- | ---------------------- |
 * | 1–4    | nothing                      | `****`                 |
 * | 5–15   | first and last character     | `s********t`           |
 * | 16+    | first 6 and last 4           | `sk-ant**********Xy9Q` |
 */
export function maskValue(value: string): string {
  if (value.length < 5) return "*".repeat(value.length);
  if (value.length < 16) return `${value[0]}${"*".repeat(value.length - 2)}${value.at(-1)}`;
  return `${value.slice(0, 6)}${"*".repeat(Math.min(22, value.length - 10))}${value.slice(-4)}`;
}

function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return maskValue(email);
  const local = email.slice(0, at);
  const masked =
    local.length <= 2
      ? "*".repeat(local.length)
      : `${local[0]}${"*".repeat(local.length - 2)}${local.at(-1)}`;
  return masked + email.slice(at);
}

/** Mask the middle five digits, keeping spaces, dashes and the country code. */
function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7) return maskValue(phone);
  const start = Math.floor((digits.length - 5) / 2);
  let index = 0;
  return phone.replace(/\d/g, (digit) => {
    const masked = index >= start && index < start + 5 ? "*" : digit;
    index++;
    return masked;
  });
}

/** Keep the first 6 and last 4 digits of a card number, as PCI DSS allows. */
function maskCard(card: string): string {
  const digits = card.replace(/\D/g, "");
  return `${digits.slice(0, 6)}${"*".repeat(digits.length - 10)}${digits.slice(-4)}`;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

// ---------------------------------------------------------------------------
// Patterns in text
// ---------------------------------------------------------------------------

const PEM_RE = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// 13 to 19 digits, optionally grouped with spaces or dashes, starting 2 to 6
// (the card networks). Only redacted when the Luhn check passes, so order
// numbers and timestamps are left alone.
const CARD_RE = /(?<![\w.])[2-6]\d{3}(?:[ -]?\d){9,15}(?![\w.])/g;
// International numbers need a leading +. Local numbers need a leading 0 and
// ten digits (Australian style), so dates, times and IDs don't match.
const PHONE_RE =
  /(?<![\w+])(?:\+\d{1,3}[ -]?(?:\(\d{1,4}\)[ -]?)?\d(?:[ -]?\d){6,11}|\(?0[2-9]\)?(?:[ -]?\d){8})(?![\w])/g;

/**
 * Redact email addresses, phone numbers, card numbers and PEM private keys
 * wherever they appear in a string.
 */
export function redactString(text: string): string {
  if (text.length < 6) return text;
  let result = text;
  if (result.includes("PRIVATE KEY-----")) {
    result = result.replace(
      PEM_RE,
      (_match, kind: string) =>
        `-----BEGIN ${kind}PRIVATE KEY-----[REDACTED]-----END ${kind}PRIVATE KEY-----`,
    );
  }
  if (result.includes("@")) result = result.replace(EMAIL_RE, maskEmail);
  if (/\d/.test(result)) {
    result = result.replace(CARD_RE, (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? maskCard(match) : match;
    });
    result = result.replace(PHONE_RE, maskPhone);
  }
  return result;
}

/** Mask a value found under a sensitive key, using the key to pick how. */
function maskByKey(value: string, key: string): string {
  // Keep an HTTP auth scheme readable. A Basic credential is only base64 of
  // user:password, so none of it is kept.
  const scheme = /^(basic|bearer|digest|token)\s+/i.exec(value)?.[0];
  if (scheme) {
    return /^basic/i.test(scheme)
      ? `${scheme}[REDACTED]`
      : `${scheme}${maskValue(value.slice(scheme.length))}`;
  }
  const name = normalizeKey(key);
  if (name.includes("email") && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return maskEmail(value);
  if ((name.includes("phone") || name.includes("mobile")) && /^\+?[\d\s()-]{8,}$/.test(value)) {
    return maskPhone(value);
  }
  if (/^[\d\s-]{13,23}$/.test(value)) {
    const digits = value.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19) return maskCard(value);
  }
  if (value.includes("PRIVATE KEY-----")) return redactString(value);
  return maskValue(value);
}

// ---------------------------------------------------------------------------
// JWTs and base64 JSON
// ---------------------------------------------------------------------------

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function decodeJson(segment: string): unknown {
  try {
    const binary = atob(segment.replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(decoder.decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
  } catch {
    return undefined;
  }
}

function encodeJson(value: unknown): string {
  let binary = "";
  for (const byte of encoder.encode(JSON.stringify(value))) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A JWT keeps its header, has its payload redacted and loses its signature. A
 * JWE keeps only its header. Other base64 JSON is decoded, redacted and
 * re-encoded. Returns `undefined` when the string isn't any of these.
 */
function redactEncoded(value: string, walker: Walker, depth: number): string | undefined {
  const bearer = /^bearer\s+/i.exec(value)?.[0] ?? "";
  const token = value.slice(bearer.length);
  if (!token.startsWith("eyJ") || token.length < 12) return undefined;
  const parts = token.split(".");
  if (parts.length === 5) return `${bearer}${parts[0]}.[REDACTED]`;
  if (parts.length === 3 && parts[0] && parts[1] && decodeJson(parts[0]) !== undefined) {
    const payload = decodeJson(parts[1]);
    if (payload === undefined) return `${bearer}${parts[0]}.[REDACTED]`;
    return `${bearer}${parts[0]}.${encodeJson(walker.walk(payload, undefined, depth + 1))}.[SIGNATURE]`;
  }
  if (parts.length === 1) {
    const decoded = decodeJson(token);
    if (decoded !== undefined && typeof decoded === "object") {
      return bearer + encodeJson(walker.walk(decoded, undefined, depth + 1));
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Walking values
// ---------------------------------------------------------------------------

/** A rough serialised size, without serialising. Looks one level deep. */
function estimateBytes(value: object): number {
  let size = 2;
  const add = (item: unknown) => {
    if (typeof item === "string") size += item.length + 3;
    else if (item !== null && typeof item === "object") {
      size += 32 + (Array.isArray(item) ? item.length : Object.keys(item).length) * 24;
    } else size += 8;
  };
  if (Array.isArray(value)) for (const item of value) add(item);
  else
    for (const key in value) {
      size += key.length + 3;
      add((value as Record<string, unknown>)[key]);
    }
  return size;
}

class Walker {
  // Objects on the path from the root to the current value. Using the path,
  // not everything seen, means an object that appears twice isn't mistaken
  // for a circular reference.
  private readonly path = new Set<object>();

  private readonly matcher: KeyMatcher;
  private readonly maxDepth: number;
  private readonly maxBytes: number;
  private readonly maxString: number;

  constructor(matcher: KeyMatcher, maxDepth: number, maxBytes: number, maxString: number) {
    this.matcher = matcher;
    this.maxDepth = maxDepth;
    this.maxBytes = maxBytes;
    this.maxString = maxString;
  }

  walk(value: unknown, key: string | undefined, depth: number): unknown {
    switch (typeof value) {
      case "string":
        return this.string(value, key, depth);
      case "number":
      case "boolean":
        return key !== undefined && matches(key, this.matcher) ? "[REDACTED]" : value;
      case "bigint":
        return key !== undefined && matches(key, this.matcher) ? "[REDACTED]" : value.toString();
      case "function":
        return `[Function ${value.name || "anonymous"}]`;
      case "symbol":
        return value.toString();
      case "object":
        return value === null ? null : this.object(value, key, depth);
      default:
        return value;
    }
  }

  private string(value: string, key: string | undefined, depth: number): string {
    const text =
      value.length > this.maxString
        ? `${value.slice(0, this.maxString)}…[+${value.length - this.maxString} chars]`
        : value;
    const encoded = redactEncoded(text, this, depth);
    if (encoded !== undefined) return encoded;
    if (key !== undefined && matches(key, this.matcher)) return maskByKey(text, key);
    return redactString(text);
  }

  private object(value: object, key: string | undefined, depth: number): unknown {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
    }
    if (depth >= this.maxDepth) return Array.isArray(value) ? "[ ... ]" : "{ ... }";
    if (this.path.has(value)) return "[Circular]";
    this.path.add(value);
    try {
      return this.container(value, key, depth);
    } finally {
      this.path.delete(value);
    }
  }

  private container(value: object, key: string | undefined, depth: number): unknown {
    const next = depth + 1;
    if (value instanceof Error) return this.error(value, next);
    if (Array.isArray(value)) {
      if (estimateBytes(value) > this.maxBytes) return this.skipped(value);
      // Items inherit the array's key, so every entry in `emails` is masked.
      return value.map((item) => this.walk(item, key, next));
    }
    if (value instanceof Map) return this.walk(Object.fromEntries(value), key, depth);
    if (value instanceof Set) return this.walk([...value], key, depth);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      return `[${value.constructor.name}(${value.byteLength} bytes)]`;
    }
    if (typeof Headers !== "undefined" && value instanceof Headers) {
      return this.walk(Object.fromEntries(value), key, depth);
    }
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") return this.walk(toJSON.call(value), key, next);

    if (estimateBytes(value) > this.maxBytes) return this.skipped(value);
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) result[k] = this.walk(v, k, next);
    return result;
  }

  private error(error: Error, depth: number): Record<string, unknown> {
    const result: Record<string, unknown> = {
      name: error.name,
      message: redactString(error.message),
    };
    // Extra fields such as `code` or `status`, walked like any other object.
    for (const [k, v] of Object.entries(error)) {
      if (k !== "name" && k !== "message" && k !== "stack" && k !== "cause") {
        result[k] = this.walk(v, k, depth);
      }
    }
    if (error.cause !== undefined) result.cause = this.walk(error.cause, undefined, depth);
    if (error.stack) result.stack = redactString(error.stack);
    return result;
  }

  private skipped(value: object): string {
    return `[Skipped: about ${Math.ceil(estimateBytes(value) / 1024)} KB]`;
  }
}

/** Redacts one value, with its options already worked out. */
export type Redactor = (value: unknown) => unknown;

/** Build a redactor once and reuse it for every call. */
export function createRedactor(options: RedactOptions = {}): Redactor {
  const matcher = keyMatcher(options.keys);
  const maxDepth = options.maxDepth ?? 8;
  const maxBytes = options.maxBytes ?? 16_384;
  const maxString = options.maxStringLength ?? 8_192;
  return (value) => new Walker(matcher, maxDepth, maxBytes, maxString).walk(value, undefined, 0);
}

/**
 * Return a redacted copy of any value. The original is never changed.
 *
 * @example
 * redact({ user: { email: "dana@example.com", name: "Dana" }, password: "hunter22" });
 * // { user: { email: "d**a@example.com", name: "Dana" }, password: "h******2" }
 */
export function redact(value: unknown, options?: RedactOptions): unknown {
  return createRedactor(options)(value);
}

const ALWAYS_SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
]);

/**
 * Redact sensitive HTTP headers. Accepts a `Headers` object or a plain object.
 * Header names are lower-cased.
 */
export function sanitizeHeaders(
  headers: Headers | Record<string, unknown>,
  extraKeys?: readonly string[],
): Record<string, unknown> {
  const matcher = keyMatcher(extraKeys);
  const walker = new Walker(matcher, 4, 16_384, 8_192);
  const entries =
    typeof Headers !== "undefined" && headers instanceof Headers
      ? [...headers.entries()]
      : Object.entries(headers);
  const result: Record<string, unknown> = {};
  for (const [rawName, value] of entries) {
    const name = rawName.toLowerCase();
    if (ALWAYS_SENSITIVE_HEADERS.has(name) || matches(name, matcher)) {
      const encoded = typeof value === "string" ? redactEncoded(value, walker, 0) : undefined;
      result[name] =
        encoded ??
        (typeof value === "string" ? maskByKey(value, name) : walker.walk(value, name, 0));
    } else {
      result[name] = walker.walk(value, undefined, 0);
    }
  }
  return result;
}
