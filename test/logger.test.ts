import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  createLogger,
  formatGCP,
  formatJSON,
  formatPretty,
  generateCorrelationId,
  type LogEntry,
  Logger,
  LogLevel,
  memoryWriter,
  parseLevel,
} from "../src";

function setup(level: LogLevel | string = LogLevel.TRACE) {
  const memory = memoryWriter();
  const logger = createLogger("test", undefined, { level, writer: memory.write });
  return { memory, logger };
}

const entry = (overrides: Partial<LogEntry> = {}): LogEntry => ({
  level: LogLevel.INFO,
  levelName: "INFO",
  timestamp: "2026-12-11T08:05:14.123Z",
  service: "billing",
  message: "Invoice sent",
  ...overrides,
});

describe("levels", () => {
  test("parseLevel reads names, numbers and common aliases", () => {
    expect(parseLevel("debug")).toBe(LogLevel.DEBUG);
    expect(parseLevel(" WARN ")).toBe(LogLevel.WARN);
    expect(parseLevel("warning")).toBe(LogLevel.WARN);
    expect(parseLevel("fatal")).toBe(LogLevel.PANIC);
    expect(parseLevel("4")).toBe(LogLevel.DEBUG);
    expect(parseLevel(0)).toBe(LogLevel.PANIC);
    expect(parseLevel(6)).toBeUndefined();
    expect(parseLevel("loud")).toBeUndefined();
    expect(parseLevel(undefined)).toBeUndefined();
  });

  test("writes the level and everything more severe", () => {
    const { memory, logger } = setup("warn");
    logger.panic("p");
    logger.error("e");
    logger.warn("w");
    logger.info("i");
    logger.log("l");
    logger.debug("d");
    logger.trace("t");
    // log is written whatever the level, like console.log.
    expect(memory.entries.map((e) => [e.levelName, e.message])).toEqual([
      ["PANIC", "p"],
      ["ERROR", "e"],
      ["WARN", "w"],
      ["INFO", "l"],
    ]);
  });

  test("writes everything at TRACE, with log as INFO", () => {
    const { memory, logger } = setup();
    for (const method of ["panic", "error", "warn", "info", "log", "debug", "trace"] as const) {
      logger[method](method);
    }
    expect(memory.entries.map((e) => e.level)).toEqual([0, 1, 2, 3, 3, 4, 5]);
  });

  test("setLevel changes the level and ignores nonsense", () => {
    const { logger } = setup("info");
    logger.setLevel("debug");
    expect(logger.getLevel()).toBe(LogLevel.DEBUG);
    logger.setLevel("loud");
    expect(logger.getLevel()).toBe(LogLevel.DEBUG);
    expect(logger.isEnabled(LogLevel.TRACE)).toBe(false);
    expect(logger.isEnabled(LogLevel.DEBUG)).toBe(true);
  });

  test("defaults to INFO", () => {
    const saved = process.env.LOG_LEVEL;
    delete process.env.LOG_LEVEL;
    try {
      expect(createLogger("x").getLevel()).toBe(LogLevel.INFO);
    } finally {
      if (saved !== undefined) process.env.LOG_LEVEL = saved;
    }
  });

  test("reads LOG_LEVEL and LOG_FORMAT when there is a process", () => {
    const saved = { level: process.env.LOG_LEVEL, format: process.env.LOG_FORMAT };
    process.env.LOG_LEVEL = "error";
    process.env.LOG_FORMAT = "json";
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const logger = createLogger("x");
      expect(logger.getLevel()).toBe(LogLevel.ERROR);
      logger.error("json please");
      expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ message: "json please" });
    } finally {
      log.mockRestore();
      for (const [key, value] of [
        ["LOG_LEVEL", saved.level],
        ["LOG_FORMAT", saved.format],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("entries", () => {
  test("carry the level, service, message and an ISO timestamp", () => {
    const { memory, logger } = setup();
    logger.info("hello");
    const [e] = memory.entries;
    expect(e).toMatchObject({ level: 3, levelName: "INFO", service: "test", message: "hello" });
    expect(e?.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(e && "data" in e).toBe(false);
    expect(e && "context" in e).toBe(false);
  });

  test("keep one data argument as it is and gather several into an array", () => {
    const { memory, logger } = setup();
    logger.info("one", { a: 1 });
    logger.info("two", { a: 1 }, "b", 3);
    expect(memory.entries[0]?.data).toEqual({ a: 1 });
    expect(memory.entries[1]?.data).toEqual([{ a: 1 }, "b", 3]);
  });

  test("take an Error as the message", () => {
    const { memory, logger } = setup();
    logger.error(new Error("broken"), { id: 7 });
    const [e] = memory.entries;
    expect(e?.message).toBe("broken");
    expect(e?.data).toMatchObject([{ name: "Error", message: "broken" }, { id: 7 }]);
  });

  test("are redacted, message and data", () => {
    const { memory, logger } = setup();
    const data = { user: { email: "dana@example.com" }, password: "hunter22" };
    logger.info("signup from dana@example.com", data);
    expect(memory.entries[0]?.message).toBe("signup from d**a@example.com");
    expect(memory.entries[0]?.data).toEqual({
      user: { email: "d**a@example.com" },
      password: "h******2",
    });
    expect(data.password).toBe("hunter22");
  });

  test("use extra redaction keys", () => {
    const memory = memoryWriter();
    const logger = createLogger("t", undefined, {
      writer: memory.write,
      redact: { keys: ["abn"] },
    });
    logger.info("supplier", { abn: "51824753556", name: "Acme" });
    expect(memory.entries[0]?.data).toEqual({ abn: "5*********6", name: "Acme" });
  });

  test("are left alone when redaction is off", () => {
    const memory = memoryWriter();
    const logger = createLogger("t", undefined, { writer: memory.write, redact: false });
    logger.info("dana@example.com", { password: "hunter22" });
    expect(memory.entries[0]).toMatchObject({
      message: "dana@example.com",
      data: { password: "hunter22" },
    });
  });

  test("skip all work below the level", () => {
    const { memory, logger } = setup("info");
    let built = false;
    const expensive = {
      get value() {
        built = true;
        return 1;
      },
    };
    logger.debug("skipped", expensive);
    expect(built).toBe(false);
    expect(memory.entries).toHaveLength(0);
  });
});

describe("context", () => {
  test("is added to every entry, and redacted", () => {
    const memory = memoryWriter();
    const logger = createLogger(
      "t",
      { correlationId: "c-1", sub: "u-1", email: "dana@example.com", skip: undefined },
      { writer: memory.write },
    );
    logger.info("a");
    logger.info("b");
    for (const e of memory.entries) {
      expect(e.context).toEqual({ correlationId: "c-1", sub: "u-1", email: "d**a@example.com" });
    }
    expect(logger.context).toEqual({ correlationId: "c-1", sub: "u-1", email: "dana@example.com" });
  });

  test("child loggers add to the parent's context", () => {
    const memory = memoryWriter();
    const parent = createLogger(
      "t",
      { correlationId: "c-1", path: "/a" },
      { writer: memory.write },
    );
    const child = parent.child({ path: "/b", act: "agent-1" });
    child.info("hi");
    expect(memory.entries[0]?.context).toEqual({
      correlationId: "c-1",
      path: "/b",
      act: "agent-1",
    });
    expect(parent.context).toEqual({ correlationId: "c-1", path: "/a" });
  });

  test("child loggers inherit settings, and changing them leaves the parent alone", () => {
    const memory = memoryWriter();
    const parent = createLogger("t", undefined, { level: "warn", writer: memory.write });
    const child = parent.child({ correlationId: "c-2" });
    expect(child).toBeInstanceOf(Logger);
    expect(child.service).toBe("t");
    child.info("dropped");
    child.setLevel("debug");
    child.info("kept");
    parent.info("dropped too");
    expect(memory.entries.map((e) => e.message)).toEqual(["kept"]);
    expect(parent.getLevel()).toBe(LogLevel.WARN);
  });
});

describe("methods", () => {
  test("are bound, so they can be passed around", () => {
    const { memory, logger } = setup();
    const { info, error } = logger;
    info("detached");
    error(new Error("x"));
    expect(memory.entries.map((e) => e.message)).toEqual(["detached", "x"]);
  });

  test("event picks the level from the outcome and redacts headers", () => {
    const { memory, logger } = setup();
    logger.event({ method: "GET", path: "/a", status: 200, duration: 4 });
    logger.event({ method: "POST", path: "/b", status: 404 });
    logger.event({
      method: "POST",
      path: "/c",
      status: 502,
      headers: new Headers({ authorization: "Bearer abcdefghijklmnop" }),
    });
    logger.event({ path: "/d", error: new Error("x") });
    expect(memory.entries.map((e) => [e.levelName, e.message])).toEqual([
      ["INFO", "GET /a 200"],
      ["WARN", "POST /b 404"],
      ["ERROR", "POST /c 502"],
      ["ERROR", "/d"],
    ]);
    expect(memory.entries[2]?.data).toMatchObject({
      headers: { authorization: "Bearer abcdef******mnop" },
    });
  });

  test("a failing writer doesn't throw", () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    const logger = createLogger("t", undefined, {
      writer: () => {
        throw new Error("disk full");
      },
    });
    expect(() => logger.info("x")).not.toThrow();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  test("the service name defaults to SERVICE_NAME, then app, and can't be blank", () => {
    const saved = process.env.SERVICE_NAME;
    try {
      delete process.env.SERVICE_NAME;
      expect(createLogger().service).toBe("app");
      process.env.SERVICE_NAME = "billing";
      expect(new Logger().service).toBe("billing");
    } finally {
      if (saved === undefined) delete process.env.SERVICE_NAME;
      else process.env.SERVICE_NAME = saved;
    }
    expect(() => createLogger("  ")).toThrow(TypeError);
  });

  test("setFormat and setWriter swap the output", () => {
    const lines: unknown[][] = [];
    const { logger } = setup();
    logger.setWriter((_level, args) => lines.push(args));
    logger.setFormat("json");
    logger.info("x");
    expect(JSON.parse(String(lines[0]?.[0]))).toMatchObject({ level: "INFO", message: "x" });
  });
});

describe("formatters", () => {
  test("pretty puts the time, service and correlation ID before the message", () => {
    expect(formatPretty(entry())).toEqual(["[INFO ] 08:05:14.123 [billing] Invoice sent"]);
    expect(
      formatPretty(entry({ context: { correlationId: "c-1" }, data: { invoiceId: "INV-1" } })),
    ).toEqual(["[INFO ] 08:05:14.123 [billing] (c-1) Invoice sent", { invoiceId: "INV-1" }]);
    expect(formatPretty(entry({ message: "", data: { a: 1 } }))).toEqual([
      "[INFO ] 08:05:14.123 [billing]",
      { a: 1 },
    ]);
  });

  test("json writes one line with context at the top level", () => {
    const [line] = formatJSON(
      entry({ context: { correlationId: "c-1", message: "ignored" }, data: { n: 1 } }),
    );
    expect(line).toBe(
      '{"level":"INFO","timestamp":"2026-12-11T08:05:14.123Z","service":"billing","message":"Invoice sent","correlationId":"c-1","data":{"n":1}}',
    );
  });

  test("gcp uses Google's severity names", () => {
    const severity = (levelName: LogEntry["levelName"]) =>
      JSON.parse(String(formatGCP(entry({ levelName }))[0])).severity;
    expect(severity("PANIC")).toBe("EMERGENCY");
    expect(severity("WARN")).toBe("WARNING");
    expect(severity("TRACE")).toBe("DEBUG");
    expect(JSON.parse(String(formatGCP(entry())[0]))).toMatchObject({
      serviceContext: { service: "billing" },
    });
  });
});

describe("writers", () => {
  afterEach(() => {
    for (const method of ["error", "warn", "info", "debug", "log"] as const) {
      (console[method] as unknown as { mockRestore?: () => void }).mockRestore?.();
    }
  });

  test("the console writer picks the console method by level", () => {
    const spies = {
      error: spyOn(console, "error").mockImplementation(() => {}),
      warn: spyOn(console, "warn").mockImplementation(() => {}),
      info: spyOn(console, "info").mockImplementation(() => {}),
      debug: spyOn(console, "debug").mockImplementation(() => {}),
    };
    const logger = createLogger("t", undefined, { level: "trace" });
    logger.panic("p");
    logger.error("e");
    logger.warn("w");
    logger.info("i");
    logger.debug("d");
    logger.trace("t");
    expect(spies.error).toHaveBeenCalledTimes(2);
    expect(spies.warn).toHaveBeenCalledTimes(1);
    expect(spies.info).toHaveBeenCalledTimes(1);
    expect(spies.debug).toHaveBeenCalledTimes(2);
  });

  test("JSON formats write with console.log", () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    createLogger("t", undefined, { format: "gcp" }).error("e");
    expect(log).toHaveBeenCalledTimes(1);
  });

  test("the memory writer can filter and clear", () => {
    const { memory, logger } = setup();
    logger.warn("a");
    logger.info("b");
    expect(memory.at(LogLevel.WARN).map((e) => e.message)).toEqual(["a"]);
    memory.clear();
    expect(memory.entries).toHaveLength(0);
  });
});

test("generateCorrelationId makes v4 UUIDs", () => {
  const id = generateCorrelationId();
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(generateCorrelationId()).not.toBe(id);
});
