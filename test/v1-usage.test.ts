// Version 1 usage that still works in version 2. Setup changed (the Logger
// constructor, ServerMode, expandedMode and so on), but calls on a logger
// written for version 1 should carry on working.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { LogLevel, logger, memoryWriter } from "../src";

const memory = memoryWriter();

beforeEach(() => {
  logger.setWriter(memory.write);
  logger.setLevel("info");
  memory.clear();
});

afterEach(() => {
  memory.clear();
});

describe("version 1 calls", () => {
  test("logger is exported ready to use", () => {
    logger.info("ready");
    expect(memory.entries[0]).toMatchObject({ levelName: "INFO", message: "ready" });
  });

  test("any number of arguments, of any type", () => {
    const a = 1;
    const b = "foo";
    logger.error("An error occured", "myFunction is not defined", "using", a, b);
    expect(memory.entries[0]).toMatchObject({
      message: "An error occured",
      data: ["myFunction is not defined", "using", 1, "foo"],
    });
  });

  test("an object as the first argument is kept as data", () => {
    logger.info({ a: 1, b: "foo" });
    logger.warn(42, true);
    logger.info();
    expect(memory.entries.map((e) => [e.message, e.data])).toEqual([
      ["", { a: 1, b: "foo" }],
      ["", [42, true]],
      ["", undefined],
    ]);
  });

  test("an Error is serialised", () => {
    logger.error("An error occured", new ReferenceError("myFunction is not defined"));
    expect(memory.entries[0]?.data).toMatchObject({
      name: "ReferenceError",
      message: "myFunction is not defined",
    });
  });

  test("log is written whatever the level", () => {
    logger.setLevel("error");
    logger.log("always");
    logger.info("hidden");
    expect(memory.entries.map((e) => e.message)).toEqual(["always"]);
  });

  test("setLevel takes names, numbers and the old second argument, and returns the level", () => {
    expect(logger.setLevel("debug", false)).toBe(LogLevel.DEBUG);
    expect(logger.setLevel(5)).toBe(LogLevel.TRACE);
    expect(logger.setLevel(LogLevel.WARN, true)).toBe(LogLevel.WARN);
    expect(logger.getLevel()).toBe(LogLevel.WARN);
    logger.trace("hidden");
    logger.warn("shown");
    expect(memory.entries.map((e) => e.message)).toEqual(["shown"]);
  });

  test("setCorrelation adds to the context", () => {
    const log = logger.child({});
    log.setCorrelation("123456");
    log.setCorrelation({ tenant: "acme" });
    log.info("tagged");
    expect(memory.entries[0]?.context).toEqual({ correlationId: "123456", tenant: "acme" });
    log.setCorrelation({ correlationId: "789" });
    expect(log.context).toEqual({ correlationId: "789", tenant: "acme" });
  });

  test("the methods can be detached", () => {
    const { error, warn, info, debug, trace } = logger;
    logger.setLevel("trace");
    for (const method of [error, warn, info, debug, trace]) method("x");
    expect(memory.entries).toHaveLength(5);
  });
});
