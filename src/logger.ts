import { LEVEL_NAMES, LogLevel, parseLevel } from "./levels";
import {
  consoleWriter,
  FORMATS,
  type FormatName,
  flatWriter,
  type LogContext,
  type LogEntry,
  type LogFormatter,
  type LogWriter,
} from "./output";
import { createRedactor, type RedactOptions, type Redactor } from "./redact";

/** Options for {@link createLogger}. */
export interface LoggerConfig {
  /**
   * The most verbose level to write. A level, its name or its number.
   * @default the LOG_LEVEL environment variable, or INFO
   */
  level?: LogLevel | string;
  /**
   * `"pretty"`, `"json"`, `"gcp"` or your own formatter.
   * @default the LOG_FORMAT environment variable, or "pretty"
   */
  format?: FormatName | LogFormatter;
  /**
   * Where entries go. Defaults to {@link consoleWriter} for pretty output and
   * {@link flatWriter} for the JSON formats.
   */
  writer?: LogWriter;
  /**
   * Redaction settings, or `false` to log everything as it is. Only turn it
   * off where nothing sensitive can reach the log.
   * @default {}
   */
  redact?: RedactOptions | false;
}

/** The request and response details {@link Logger.event} records. */
export interface RequestEvent {
  method?: string;
  path?: string;
  status?: number;
  /** Milliseconds. */
  duration?: number;
  headers?: Headers | Record<string, unknown>;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  response?: unknown;
  error?: unknown;
}

/**
 * A level method. The message is normally a string; an `Error` supplies its
 * own message, and any other value is logged as data with an empty message.
 */
type LogMethod = (message?: unknown, ...data: unknown[]) => void;

/** `process.env`, where there is one. Workers and browsers have none. */
function environment(name: string): string | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  return env?.[name];
}

interface Settings {
  level: LogLevel;
  formatter: LogFormatter;
  writer: LogWriter;
  redactor: Redactor | undefined;
}

function resolve(config: LoggerConfig = {}): Settings {
  const level = parseLevel(config.level ?? environment("LOG_LEVEL")) ?? LogLevel.INFO;
  const format = config.format ?? environment("LOG_FORMAT")?.toLowerCase() ?? "pretty";
  const formatter =
    typeof format === "function" ? format : (FORMATS[format as FormatName] ?? FORMATS.pretty);
  const writer = config.writer ?? (formatter === FORMATS.pretty ? consoleWriter : flatWriter);
  const redactor = config.redact === false ? undefined : createRedactor(config.redact);
  return { level, formatter, writer, redactor };
}

/**
 * A structured logger. Each entry carries the service name, the logger's
 * context and a timestamp, and is redacted before it is written.
 *
 * The level methods are bound, so they can be passed around on their own:
 * `promise.catch(logger.error)` works.
 */
export class Logger {
  readonly service: string;
  #settings: Settings;
  #context: LogContext | undefined;
  #redactedContext: LogContext | undefined;

  /**
   * @param service The service name on every entry. Defaults to the
   *   SERVICE_NAME environment variable, or "app".
   */
  constructor(service?: string, context?: LogContext, config?: LoggerConfig) {
    const name = service ?? environment("SERVICE_NAME") ?? "app";
    if (typeof name !== "string" || !name.trim()) {
      throw new TypeError("A logger's service name must be a non-empty string");
    }
    this.service = name.trim();
    this.#settings = resolve(config);
    this.#setContext(context);
  }

  #setContext(context: LogContext | undefined): void {
    const defined = context
      ? Object.fromEntries(Object.entries(context).filter(([, value]) => value !== undefined))
      : {};
    this.#context = Object.keys(defined).length ? defined : undefined;
    // Context is the same on every entry, so redact it once.
    this.#redactedContext =
      this.#context && this.#settings.redactor
        ? (this.#settings.redactor(this.#context) as LogContext)
        : this.#context;
  }

  #write(level: LogLevel, message: unknown, data: unknown[], always = false): void {
    if (level > this.#settings.level && !always) return;
    try {
      const { redactor, formatter, writer } = this.#settings;
      let text: string;
      let items = data;
      if (typeof message === "string") {
        text = message;
      } else if (message instanceof Error) {
        text = message.message;
        items = [message, ...data];
      } else {
        // logger.info({ a: 1 }) keeps the object as data rather than
        // logging "[object Object]".
        text = "";
        items = message === undefined && data.length === 0 ? data : [message, ...data];
      }
      const value = items.length === 0 ? undefined : items.length === 1 ? items[0] : items;
      const entry: LogEntry = {
        level,
        levelName: LEVEL_NAMES[level] ?? "INFO",
        timestamp: new Date().toISOString(),
        service: this.service,
        message: redactor ? (redactor(text) as string) : text,
      };
      if (this.#redactedContext) entry.context = this.#redactedContext;
      if (value !== undefined) entry.data = redactor ? redactor(value) : value;
      writer(level, formatter(entry), entry);
    } catch (error) {
      // Logging must never take the caller down with it.
      try {
        console.error(`[${this.service}] the logger failed to write an entry`, error);
      } catch {
        // Nowhere left to report it.
      }
    }
  }

  /** The system can't continue. */
  readonly panic: LogMethod = (message, ...data) => this.#write(LogLevel.PANIC, message, data);
  /** Something failed. */
  readonly error: LogMethod = (message, ...data) => this.#write(LogLevel.ERROR, message, data);
  /** Something is wrong but work carries on. */
  readonly warn: LogMethod = (message, ...data) => this.#write(LogLevel.WARN, message, data);
  /** Normal operation worth recording. */
  readonly info: LogMethod = (message, ...data) => this.#write(LogLevel.INFO, message, data);
  /**
   * Like `console.log`: written as INFO, but whatever the level, so output you
   * always want to see doesn't disappear when the level is turned down.
   */
  readonly log: LogMethod = (message, ...data) => this.#write(LogLevel.INFO, message, data, true);
  /** Detail for debugging. */
  readonly debug: LogMethod = (message, ...data) => this.#write(LogLevel.DEBUG, message, data);
  /** Step-by-step detail. */
  readonly trace: LogMethod = (message, ...data) => this.#write(LogLevel.TRACE, message, data);

  /**
   * Record a request and its outcome in one INFO entry (WARN for 4xx, ERROR
   * for 5xx or when `error` is set). Headers are redacted like everything else.
   */
  readonly event = (event: RequestEvent): void => {
    const level =
      event.error !== undefined || (event.status ?? 0) >= 500
        ? LogLevel.ERROR
        : (event.status ?? 0) >= 400
          ? LogLevel.WARN
          : LogLevel.INFO;
    const summary = [event.method, event.path, event.status].filter((p) => p !== undefined);
    const headers =
      typeof Headers !== "undefined" && event.headers instanceof Headers
        ? Object.fromEntries(event.headers)
        : event.headers;
    this.#write(level, summary.length ? summary.join(" ") : "Request", [{ ...event, headers }]);
  };

  /**
   * A logger with more context: the parent's context plus `context`, which
   * wins where they overlap. It starts with the parent's level, format, writer
   * and redaction settings; changing them later affects only the child.
   */
  child(context: LogContext): Logger {
    const child = new Logger(this.service);
    child.#settings = { ...this.#settings };
    child.#setContext({ ...this.#context, ...context });
    return child;
  }

  /** The context on every entry, before redaction. */
  get context(): Readonly<LogContext> | undefined {
    return this.#context;
  }

  getLevel(): LogLevel {
    return this.#settings.level;
  }

  /**
   * Change the level. Accepts a level, its name or its number, and returns the
   * level now in force. Invalid values are ignored. The second argument is
   * accepted for version 1 callers and has no effect.
   */
  setLevel(level: LogLevel | string | number, _announce?: boolean): LogLevel {
    const parsed = parseLevel(level);
    if (parsed !== undefined) this.#settings.level = parsed;
    return this.#settings.level;
  }

  /**
   * Add to this logger's context in place. A string sets the correlation ID.
   * Kept for version 1 callers; {@link child} is usually better, because it
   * leaves the original logger unchanged.
   */
  setCorrelation(values: string | LogContext): void {
    const extra = typeof values === "string" ? { correlationId: values } : values;
    this.#setContext({ ...this.#context, ...extra });
  }

  /** Whether a level would be written. Use it to skip building expensive data. */
  isEnabled(level: LogLevel): boolean {
    return level <= this.#settings.level;
  }

  setFormat(format: FormatName | LogFormatter): void {
    this.#settings.formatter = typeof format === "function" ? format : FORMATS[format];
  }

  setWriter(writer: LogWriter): void {
    this.#settings.writer = writer;
  }
}

/**
 * Create a logger.
 *
 * @example
 * const logger = createLogger("billing");
 * logger.info("Invoice sent", { invoiceId: "INV-1042" });
 *
 * @example Cloudflare Workers, one child logger per request
 * const logger = createLogger("api", undefined, { format: "json", level: env.LOG_LEVEL });
 * const log = logger.child({ correlationId: crypto.randomUUID(), path: url.pathname });
 */
export function createLogger(
  service?: string,
  context?: LogContext,
  config?: LoggerConfig,
): Logger {
  return new Logger(service, context, config);
}

/** A random UUID v4 for use as a correlation ID. */
export function generateCorrelationId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  // Browsers only offer randomUUID in secure contexts.
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * A ready-made logger, for code that doesn't need its own. Its service name is
 * the SERVICE_NAME environment variable, or "app"; its level and format come
 * from LOG_LEVEL and LOG_FORMAT.
 *
 * @example
 * import { logger } from "@nexustech/logger";
 * logger.info("Started");
 */
export const logger: Logger = new Logger();
