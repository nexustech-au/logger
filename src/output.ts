import { type LevelName, LogLevel } from "./levels";

/** Context carried by a logger and added to every entry it writes. */
export interface LogContext {
  /** Ties together every entry for one request, across services. */
  correlationId?: string;
  /** The subject: the user the request is for. */
  sub?: string;
  /** The actor: the agent or service acting for `sub`. */
  act?: string | Record<string, string>;
  /** The request path. */
  path?: string;
  /** Anything else worth having on every entry. */
  [key: string]: unknown;
}

/** One log entry, as formatters receive it. Context and data are already redacted. */
export interface LogEntry {
  level: LogLevel;
  levelName: LevelName;
  /** ISO 8601, UTC, with milliseconds. */
  timestamp: string;
  service: string;
  message: string;
  context?: LogContext;
  data?: unknown;
}

/** Turns an entry into the arguments the writer passes on. */
export type LogFormatter = (entry: LogEntry) => unknown[];

/** Sends formatted arguments somewhere. The entry is there for writers that want it. */
export type LogWriter = (level: LogLevel, args: unknown[], entry: LogEntry) => void;

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

/**
 * For people: `[INFO ] 14:30:45.123 [service] (correlation-id) message`, with
 * the data as a separate argument so browser devtools and Node can expand it.
 */
export const formatPretty: LogFormatter = (entry) => {
  const time = entry.timestamp.slice(11, 23);
  const id = entry.context?.correlationId ? ` (${entry.context.correlationId})` : "";
  const message = entry.message ? ` ${entry.message}` : "";
  const prefix = `[${entry.levelName.padEnd(5)}] ${time} [${entry.service}]${id}${message}`;
  return entry.data === undefined ? [prefix] : [prefix, entry.data];
};

const CORE_FIELDS = new Set(["level", "severity", "timestamp", "service", "message", "data"]);

function addContext(target: Record<string, unknown>, entry: LogEntry): void {
  if (entry.context) {
    for (const [key, value] of Object.entries(entry.context)) {
      // Context can't overwrite the entry's own fields.
      if (value !== undefined && !CORE_FIELDS.has(key)) target[key] = value;
    }
  }
  if (entry.data !== undefined) target.data = entry.data;
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ message: "[logger] entry could not be serialised" });
  }
}

/**
 * For machines: one line of JSON per entry, with the context fields at the
 * top level. Suits Cloudflare Workers Logs, AWS CloudWatch, Datadog, Loki and
 * anything else that reads JSON lines.
 */
export const formatJSON: LogFormatter = (entry) => {
  const line: Record<string, unknown> = {
    level: entry.levelName,
    timestamp: entry.timestamp,
    service: entry.service,
    message: entry.message,
  };
  addContext(line, entry);
  return [stringify(line)];
};

const GCP_SEVERITY: Record<LevelName, string> = {
  PANIC: "EMERGENCY",
  ERROR: "ERROR",
  WARN: "WARNING",
  INFO: "INFO",
  DEBUG: "DEBUG",
  TRACE: "DEBUG",
};

/**
 * For Google Cloud Logging: one line of JSON with the `severity` names Google
 * recognises, and the service in `serviceContext` so Error Reporting groups it.
 */
export const formatGCP: LogFormatter = (entry) => {
  const line: Record<string, unknown> = {
    severity: GCP_SEVERITY[entry.levelName],
    timestamp: entry.timestamp,
    message: entry.message,
    serviceContext: { service: entry.service },
  };
  addContext(line, entry);
  return [stringify(line)];
};

/** Formatters by name, for `format: "json"` or `LOG_FORMAT=json`. */
export const FORMATS = { pretty: formatPretty, json: formatJSON, gcp: formatGCP } as const;

export type FormatName = keyof typeof FORMATS;

// ---------------------------------------------------------------------------
// Writers
// ---------------------------------------------------------------------------

/**
 * Writes to the console method for the level: `console.error` for PANIC and
 * ERROR, `warn`, `info`, and `console.debug` for DEBUG and TRACE. Best for
 * browsers and local development, where the console filters by method.
 */
export const consoleWriter: LogWriter = (level, args) => {
  if (level <= LogLevel.ERROR) console.error(...args);
  else if (level === LogLevel.WARN) console.warn(...args);
  else if (level === LogLevel.INFO) console.info(...args);
  else console.debug(...args);
};

/**
 * Writes everything with `console.log`. Use it with JSON output, where the
 * level is in the line itself and the platform reads it from there.
 */
export const flatWriter: LogWriter = (_level, args) => {
  console.log(...args);
};

/** A writer that keeps entries in memory, for tests. */
export interface MemoryWriter {
  write: LogWriter;
  /** Entries in the order they were written. */
  readonly entries: LogEntry[];
  /** Entries at one level. */
  at(level: LogLevel): LogEntry[];
  clear(): void;
}

/**
 * Keep entries in memory instead of writing them, for tests.
 *
 * @example
 * const memory = memoryWriter();
 * const logger = createLogger("test", undefined, { writer: memory.write });
 * logger.warn("low balance", { balance: 3 });
 * expect(memory.entries[0]?.message).toBe("low balance");
 */
export function memoryWriter(): MemoryWriter {
  const entries: LogEntry[] = [];
  return {
    write: (_level, _args, entry) => {
      entries.push(entry);
    },
    entries,
    at: (level) => entries.filter((entry) => entry.level === level),
    clear: () => {
      entries.length = 0;
    },
  };
}
