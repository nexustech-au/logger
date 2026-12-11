// Rough timings against the budgets the logger was designed to: run with
// `bun run bench`. Not part of the test suite, because timings on shared CI
// machines are too noisy to fail a build on.
import { createLogger, redact } from "../src";

const quiet = createLogger("bench", undefined, { level: "trace", writer: () => {} });
const data = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`field${i}`, `value ${i}`]));
const wide = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`key${i}`, `value ${i}`]));
const skipped = createLogger("bench", undefined, { level: "error", writer: () => {} });

function time(label: string, budget: number, runs: number, fn: () => void): boolean {
  for (let i = 0; i < 1000; i++) fn();
  const start = performance.now();
  for (let i = 0; i < runs; i++) fn();
  const ms = performance.now() - start;
  const ok = ms <= budget;
  console.log(`${ok ? "ok  " : "SLOW"} ${label}: ${ms.toFixed(1)} ms (budget ${budget} ms)`);
  return ok;
}

const results = [
  time("10,000 entries with 10-key data", 2000, 10_000, () => quiet.info("message", data)),
  time("100 redactions of a 100-key object", 500, 100, () => redact(wide)),
  time("10,000 entries below the level", 100, 10_000, () => skipped.debug("message", data)),
  time("10,000 entries with no data", 200, 10_000, () => quiet.info("message only")),
];
if (results.includes(false)) process.exitCode = 1;
