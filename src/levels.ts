/**
 * Log levels, from most severe (PANIC = 0) to most verbose (TRACE = 5).
 * A logger set to a level writes that level and everything more severe.
 */
export const LogLevel = {
  PANIC: 0,
  ERROR: 1,
  WARN: 2,
  INFO: 3,
  DEBUG: 4,
  TRACE: 5,
} as const;

export type LogLevel = (typeof LogLevel)[keyof typeof LogLevel];

export type LevelName = keyof typeof LogLevel;

export const LEVEL_NAMES: readonly LevelName[] = [
  "PANIC",
  "ERROR",
  "WARN",
  "INFO",
  "DEBUG",
  "TRACE",
];

/**
 * Read a level from a number (`3`), a name in any case (`"debug"`) or a
 * numeric string (`"4"`). Returns `undefined` when it isn't a level.
 */
export function parseLevel(value: unknown): LogLevel | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 && value <= 5 ? (value as LogLevel) : undefined;
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (/^\d$/.test(text)) return parseLevel(Number(text));
  const upper = text.toUpperCase();
  // Common spellings from other loggers.
  if (upper === "WARNING") return LogLevel.WARN;
  if (upper === "FATAL" || upper === "CRITICAL") return LogLevel.PANIC;
  return upper in LogLevel ? LogLevel[upper as LevelName] : undefined;
}
