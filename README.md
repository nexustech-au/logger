# @nexustech/logger

A structured logger for Node, Bun, browsers and Cloudflare Workers.

- **Levels that make sense**: `panic`, `error`, `warn`, `info` (and `log`), `debug`, `trace`.
- **Context on every entry**: a correlation ID, the user, the request path, or anything else, carried by the logger and its children.
- **Redaction built in**: email addresses, phone numbers, card numbers, private keys, tokens and passwords are masked before anything is written.
- **Output for people or machines**: readable lines in development, one line of JSON per entry in production, with Google Cloud's severity names when you need them.
- **Swappable output**: send entries to the console, to memory in tests, or anywhere else.
- **No dependencies**, and nothing that needs Node: it uses only standard web APIs.

## Install

```sh
bun add @nexustech/logger
# or
npm install @nexustech/logger
```

Version 2 is ESM only, and needs Node 20 or later.

## Use

```ts
import { createLogger } from "@nexustech/logger";

const logger = createLogger("billing");

logger.info("Invoice sent", { invoiceId: "INV-1042", to: "dana@example.com" });
// [INFO ] 08:05:14.123 [billing] Invoice sent { invoiceId: "INV-1042", to: "d**a@example.com" }
```

Or use the ready-made logger, whose service name comes from the `SERVICE_NAME` environment variable, or is `app`:

```ts
import { logger } from "@nexustech/logger";

logger.info("Started");
```

Each method takes a message and any number of values. One value is logged as it is; several are logged as an array. If the first argument isn't a string, it's logged as data with an empty message. An `Error` can stand in for the message:

```ts
try {
  await sendInvoice(invoice);
} catch (error) {
  logger.error(error, { invoiceId: invoice.id });
}
```

The methods are bound, so you can pass them around: `promise.catch(logger.error)` works.

## Levels

| Level   | Number | For                                    |
| ------- | ------ | -------------------------------------- |
| `PANIC` | 0      | The system can't continue              |
| `ERROR` | 1      | Something failed                       |
| `WARN`  | 2      | Something is wrong but work carries on |
| `INFO`  | 3      | Normal operation worth recording       |
| `DEBUG` | 4      | Detail for debugging                   |
| `TRACE` | 5      | Step-by-step detail                    |

A logger writes its level and everything more severe. The default is `INFO`, or the `LOG_LEVEL` environment variable where there is one.

`log` is the exception. Like `console.log`, it's always written (as `INFO`), whatever the level.

```ts
import { createLogger, LogLevel } from "@nexustech/logger";

const logger = createLogger("billing", undefined, { level: "debug" });
logger.setLevel(LogLevel.TRACE);

if (logger.isEnabled(LogLevel.DEBUG)) {
  logger.debug("Ledger", buildExpensiveSummary());
}
```

Calls below the level return straight away, without touching their arguments.

## Context

Give a logger context and it goes on every entry. `child()` makes a logger with the parent's context plus more, which suits one logger per request:

```ts
const logger = createLogger("api", { region: "syd" });

export default {
  async fetch(request: Request) {
    const log = logger.child({
      correlationId: request.headers.get("x-correlation-id") ?? crypto.randomUUID(),
      path: new URL(request.url).pathname,
    });
    log.info("Request received");
    // ...
  },
};
```

The named fields are `correlationId`, `sub` (the user), `act` (an agent acting for the user) and `path`, but any field is allowed. Context is redacted like everything else. A child starts with its parent's settings; changing a child's level or output doesn't affect the parent.

## Output

Choose a format with `format`, or with the `LOG_FORMAT` environment variable:

| Format     | Writes                                                                   | For                                                |
| ---------- | ------------------------------------------------------------------------ | -------------------------------------------------- |
| `"pretty"` | `[INFO ] 08:05:14.123 [api] (correlation-id) message`, then the data     | Development, browsers                              |
| `"json"`   | One line of JSON, with context fields at the top level                   | Cloudflare Workers Logs, CloudWatch, Datadog, Loki |
| `"gcp"`    | One line of JSON with `severity` and `serviceContext`, as Google expects | Google Cloud Logging and Error Reporting           |

```ts
const logger = createLogger("api", undefined, { format: "json", level: env.LOG_LEVEL });
logger.info("Payment captured", { amount: 4200 });
// {"level":"INFO","timestamp":"2026-12-11T08:05:14.123Z","service":"api","message":"Payment captured","data":{"amount":4200}}
```

A formatter is a function from an entry to the arguments to write, so you can write your own:

```ts
import type { LogFormatter } from "@nexustech/logger";

const short: LogFormatter = (entry) => [`${entry.levelName} ${entry.message}`];
logger.setFormat(short);
```

### Writers

A writer decides where the output goes. Pretty output uses `consoleWriter`, which picks `console.error`, `warn`, `info` or `debug` by level, so browser devtools can filter it. The JSON formats use `flatWriter`, which sends everything to `console.log`, because the level is in the JSON and platforms read it from there.

Writers also receive the entry itself, so you can send it anywhere:

```ts
const logger = createLogger("api", undefined, {
  format: "json",
  writer: (level, [line], entry) => {
    console.log(line);
    if (level <= LogLevel.ERROR) ctx.waitUntil(alerts.send(entry));
  },
});
```

### Request events

`event()` records a request and its outcome in one entry. The level follows the outcome: `INFO`, `WARN` for a 4xx status, `ERROR` for a 5xx status or an error.

```ts
log.event({
  method: "POST",
  path: "/api/call",
  status: 200,
  duration: 42,
  headers: request.headers,
});
```

## Redaction

Everything is redacted before it's written: the message, the context and the data. The original values are never changed.

**Sensitive keys.** A value is masked whatever it contains when its key looks sensitive: `password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `email`, `phone`, `cardNumber`, `cvv`, `dob`, `passport`, `licence`, `tfn` and others (see `DEFAULT_REDACT_KEYS`). Longer names match anywhere in a key, so `password` catches `passwordHash`. Short names, and `token`, only match a whole word, so `pan` catches `card_pan` but not `company`, and `token` catches `accessToken` but not `input_tokens`.

**Patterns in text.** Every string is scanned, whatever its key:

| Found                 | Becomes                                                                |
| --------------------- | ---------------------------------------------------------------------- |
| `dana@example.com`    | `d**a@example.com`                                                     |
| `+61 412 345 678`     | `+61 4** *** 678`                                                      |
| `0412 345 678`        | `04** *** 678`                                                         |
| `4111 1111 1111 1111` | `411111******1111` (only if it passes Luhn)                            |
| A PEM private key     | Its header and footer, with `[REDACTED]` between                       |
| A JWT                 | Its header and redacted payload, signature replaced with `[SIGNATURE]` |

Dates, times, UUIDs, amounts and order numbers are left alone.

**Masking.** Values under sensitive keys are masked by length, keeping just enough to tell them apart: up to 4 characters are hidden completely, up to 15 keep the first and last character, and longer values keep the first 6 and last 4. A `Basic` credential is hidden completely.

**Limits.** Objects nested deeper than 8 levels are cut short, circular references are marked `[Circular]`, objects over about 16 KB are skipped, and strings over 8,192 characters are truncated. All of these can be changed:

```ts
const logger = createLogger("api", undefined, {
  redact: { keys: ["abn", "bsb"], maxDepth: 6, maxBytes: 65_536 },
});
```

Pass `redact: false` to turn redaction off, but only where nothing sensitive can reach the log.

The redaction functions work on their own too:

```ts
import { redact, redactString, sanitizeHeaders } from "@nexustech/logger";

redact({ user: { email: "dana@example.com" }, password: "hunter22" });
// { user: { email: "d**a@example.com" }, password: "h******2" }

redactString("Call 0412 345 678");
// "Call 04** *** 678"

sanitizeHeaders(request.headers);
// { authorization: "Bearer abcdef******wxyz", "content-type": "application/json" }
```

## Testing

`memoryWriter()` keeps entries in memory so tests can check them:

```ts
import { createLogger, LogLevel, memoryWriter } from "@nexustech/logger";

const memory = memoryWriter();
const logger = createLogger("test", undefined, { level: "trace", writer: memory.write });

logger.warn("Low balance", { balance: 3 });

expect(memory.at(LogLevel.WARN)[0]?.data).toEqual({ balance: 3 });
memory.clear();
```

## Upgrading from version 1

Code that _uses_ a logger works unchanged: `import { logger }`, the level methods with any arguments, `log` writing whatever the level, `setLevel` with a name, a number or the old second argument, `getLevel`, and `setCorrelation`. Each entry now names its service and puts extra arguments in `data`, so the output looks different.

Code that _sets up_ a logger needs changing:

| Version 1                                  | Version 2                                                      |
| ------------------------------------------ | -------------------------------------------------------------- |
| `new Logger({ correlation, ... })`         | `createLogger(service, { correlationId }, config)`             |
| `serverMode: ServerMode.STD` or `AWS`      | `format: "json"`                                               |
| `serverMode: ServerMode.GCP`               | `format: "gcp"`                                                |
| `LOG_MODE` environment variable            | `LOG_FORMAT`: `pretty`, `json` or `gcp`                        |
| `serverCall` callback                      | `writer`                                                       |
| `logLimit`                                 | `level`                                                        |
| `expander`, `expandedMode`, `LOG_EXPANDED` | Removed. JSON strings are logged as they are                   |
| `browserMode`, `consoleSupport`            | Removed. It works the same everywhere                          |
| `NODE_ENV=test` turned on `trace`          | Set `LOG_LEVEL=trace`                                          |
| `logSpy` and Jest                          | `memoryWriter()`, with any test runner                         |
| `LogLevel` values were strings (`"error"`) | `LogLevel` values are numbers; the names still work everywhere |
| CommonJS and ESM                           | ESM only (Node 20.19+ and 22.12+ can still `require` it)       |

Errors are now serialised at every level, not just `error`, with their `cause` and extra fields. Version 2 also redacts everything by default, which version 1 didn't do at all. Check your logs for values you rely on seeing in full.

## Development

This package is developed with [Bun](https://bun.sh).

```sh
bun install
bun run check   # Biome and TypeScript
bun test        # with coverage
bun run build   # dist/
bun run bench   # timings
```

### Releasing

Releases are published from GitHub Actions with npm trusted publishing, so no npm token is stored anywhere.

1. Update `version` in `package.json` and merge to `main`.
2. Publish a GitHub release tagged `v` plus the version, for example `v2.0.0`.
3. The publish workflow checks, builds and tests the package, then stages it on npm.
4. A maintainer approves the staged version on npmjs.com with 2FA, and it goes live.

## Licence

Apache 2.0. See [LICENSE](LICENSE).
