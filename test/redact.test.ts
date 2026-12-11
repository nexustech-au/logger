import { describe, expect, test } from "bun:test";
import { maskValue, redact, redactString, sanitizeHeaders, shouldRedact } from "../src";

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const decode = (segment: string) => JSON.parse(Buffer.from(segment, "base64url").toString());

describe("shouldRedact", () => {
  test.each([
    "password",
    "userPassword",
    "password_hash",
    "email",
    "emailAddress",
    "cardNumber",
    "card_number",
    "cvv",
    "CVV2",
    "pan",
    "card_pan",
    "accessToken",
    "refresh_token",
    "idToken",
    "token",
    "apiKey",
    "X-API-Key",
    "authorization",
    "privateKey",
    "dob",
    "userDOB",
    "dateOfBirth",
    "driversLicence",
    "driverLicense",
    "otp",
  ])("redacts %s", (key) => {
    expect(shouldRedact(key)).toBe(true);
  });

  test.each([
    "company",
    "companyName",
    "expand",
    "span",
    "input_tokens",
    "outputTokens",
    "tokenizer",
    "shipping",
    "userId",
    "name",
    "status",
    "isPrivate",
  ])("keeps %s", (key) => {
    expect(shouldRedact(key)).toBe(false);
  });

  test("takes extra keys", () => {
    expect(shouldRedact("abn")).toBe(false);
    expect(shouldRedact("supplierAbn", ["abn"])).toBe(true);
    expect(shouldRedact("internalNotes", ["notes"])).toBe(true);
  });
});

describe("maskValue", () => {
  test("masks short values completely", () => {
    expect(maskValue("abcd")).toBe("****");
  });
  test("keeps the ends of medium values", () => {
    expect(maskValue("abcdefghij")).toBe("a********j");
  });
  test("keeps 6 and 4 of long values, with at most 22 stars", () => {
    expect(maskValue("abcdefghijklmnopqrst")).toBe("abcdef**********qrst");
    expect(maskValue("x".repeat(100))).toBe(`xxxxxx${"*".repeat(22)}xxxx`);
  });
});

describe("redactString", () => {
  test("masks email addresses but keeps the domain", () => {
    expect(redactString("from dana@example.com today")).toBe("from d**a@example.com today");
    expect(redactString("<jo@example.com.au>")).toBe("<**@example.com.au>");
  });

  test("masks every match", () => {
    expect(redactString("a1@x.io and b22@y.io")).toBe("**@x.io and b*2@y.io");
  });

  test("masks phone numbers but keeps their shape", () => {
    expect(redactString("call +61 412 345 678")).toBe("call +61 4** *** 678");
    expect(redactString("call 0412 345 678")).toBe("call 04** *** 678");
    expect(redactString("call (02) 9876 5432")).toBe("call (02) **** *432");
  });

  test("masks card numbers that pass the Luhn check", () => {
    expect(redactString("card 4111111111111111")).toBe("card 411111******1111");
    expect(redactString("card 4111-1111-1111-1111")).toBe("card 411111******1111");
  });

  test("leaves numbers that aren't card numbers", () => {
    expect(redactString("order 4111111111111112")).toBe("order 4111111111111112");
    expect(redactString("at 1796976315000")).toBe("at 1796976315000");
  });

  test("leaves dates, times, IDs and amounts", () => {
    const text =
      "2026-12-11T08:05:14.123Z 2026-12-11 08:05 id 550e8400-e29b-41d4-a716-446655440000 $1,234,567.89 order 1042 ABN 51 824 753 556";
    expect(redactString(text)).toBe(text);
  });

  test("replaces the body of PEM private keys", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----";
    expect(redactString(`key: ${pem} done`)).toBe(
      "key: -----BEGIN PRIVATE KEY-----[REDACTED]-----END PRIVATE KEY----- done",
    );
    expect(redactString("-----BEGIN EC PRIVATE KEY-----\nMHc")).toBe(
      "-----BEGIN EC PRIVATE KEY-----[REDACTED]-----END EC PRIVATE KEY-----",
    );
  });
});

describe("redact", () => {
  test("masks values under sensitive keys, by type", () => {
    expect(
      redact({
        email: "dana@example.com",
        mobile: "+61 412 345 678",
        cardNumber: "4111 1111 1111 1111",
        password: "hunter22",
        cvv: 123,
        isAdmin: true,
        pin: true,
      }),
    ).toEqual({
      email: "d**a@example.com",
      mobile: "+61 4** *** 678",
      cardNumber: "411111******1111",
      password: "h******2",
      cvv: "[REDACTED]",
      isAdmin: true,
      pin: "[REDACTED]",
    });
  });

  test("scans strings under any key", () => {
    expect(redact({ note: "ring 0412 345 678" })).toEqual({ note: "ring 04** *** 678" });
  });

  test("does not change its input", () => {
    const input = { user: { email: "dana@example.com" }, list: ["dana@example.com"] };
    const copy = structuredClone(input);
    redact(input);
    expect(input).toEqual(copy);
  });

  test("masks every item of an array under a sensitive key", () => {
    expect(redact({ emails: ["dana@example.com", "lee@example.com"] })).toEqual({
      emails: ["d**a@example.com", "l*e@example.com"],
    });
  });

  test("marks circular references, including in arrays", () => {
    const object: Record<string, unknown> = { a: 1 };
    object.self = object;
    const array: unknown[] = [1];
    array.push(array);
    expect(redact({ object, array })).toEqual({
      object: { a: 1, self: "[Circular]" },
      array: [1, "[Circular]"],
    });
  });

  test("doesn't mistake a shared object for a circular one", () => {
    const shared = { a: 1 };
    expect(redact({ first: shared, second: shared })).toEqual({
      first: { a: 1 },
      second: { a: 1 },
    });
  });

  test("cuts deep objects short", () => {
    const deep = { a: { b: { c: { d: [1] } } } };
    expect(redact(deep, { maxDepth: 2 })).toEqual({ a: { b: "{ ... }" } });
    expect(redact(deep, { maxDepth: 4 })).toEqual({ a: { b: { c: { d: "[ ... ]" } } } });
  });

  test("skips large objects", () => {
    const big = { html: "x".repeat(20_000) };
    expect(redact({ big })).toEqual({ big: "[Skipped: about 20 KB]" });
    expect(redact({ big }, { maxBytes: 50_000, maxStringLength: 50_000 })).toEqual({ big });
  });

  test("truncates long strings", () => {
    expect(redact("y".repeat(20), { maxStringLength: 10 })).toBe(`${"y".repeat(10)}…[+10 chars]`);
  });

  test("turns errors into plain objects, keeping extra fields and causes", () => {
    const error = Object.assign(new Error("failed for dana@example.com", { cause: "timeout" }), {
      code: "E_FAIL",
      secret: "s3cr3t-value",
    });
    const result = redact(error) as Record<string, unknown>;
    expect(result).toMatchObject({
      name: "Error",
      message: "failed for d**a@example.com",
      code: "E_FAIL",
      secret: "s**********e",
      cause: "timeout",
    });
    expect(result.stack).toStartWith("Error: failed for d**a@example.com");
  });

  test("handles dates, maps, sets, bigints, functions, symbols and binary data", () => {
    expect(
      redact({
        date: new Date("2026-12-11T00:00:00Z"),
        bad: new Date("nope"),
        map: new Map([["email", "dana@example.com"]]),
        set: new Set(["a"]),
        big: 10n,
        fn: function named() {},
        sym: Symbol("s"),
        bytes: new Uint8Array(4),
      }),
    ).toEqual({
      date: "2026-12-11T00:00:00.000Z",
      bad: "Invalid Date",
      map: { email: "d**a@example.com" },
      set: ["a"],
      big: "10",
      fn: "[Function named]",
      sym: "Symbol(s)",
      bytes: "[Uint8Array(4 bytes)]",
    });
  });

  test("uses toJSON", () => {
    const value = { toJSON: () => ({ email: "dana@example.com" }) };
    expect(redact({ value })).toEqual({ value: { email: "d**a@example.com" } });
  });

  test("redacts a JWT's payload and drops its signature", () => {
    const header = b64({ alg: "HS256", typ: "JWT" });
    const jwt = `${header}.${b64({ sub: "u1", email: "dana@example.com", name: "Zoë" })}.c2ln`;
    const result = redact({ accessToken: jwt }) as { accessToken: string };
    const [h, payload, signature] = result.accessToken.split(".");
    expect(h).toBe(header);
    expect(signature).toBe("[SIGNATURE]");
    expect(decode(payload ?? "")).toEqual({ sub: "u1", email: "d**a@example.com", name: "Zoë" });
  });

  test("keeps only the header of a JWE", () => {
    const header = b64({ alg: "RSA-OAEP", enc: "A256GCM" });
    expect(redact(`${header}.a.b.c.d`)).toBe(`${header}.[REDACTED]`);
  });

  test("redacts base64 JSON", () => {
    const encoded = b64({ password: "hunter22" });
    expect(decode(redact(encoded) as string)).toEqual({ password: "h******2" });
  });
});

describe("sanitizeHeaders", () => {
  test("redacts credentials in a Headers object and keeps the rest", () => {
    const result = sanitizeHeaders(
      new Headers({
        Authorization: "Basic ZGFuYTpodW50ZXIy",
        Cookie: "session=abc123",
        "Content-Type": "application/json",
        "X-Correlation-Id": "c-1",
      }),
    );
    expect(result).toEqual({
      authorization: "Basic [REDACTED]",
      cookie: "s************3",
      "content-type": "application/json",
      "x-correlation-id": "c-1",
    });
  });

  test("keeps a bearer JWT readable without its signature", () => {
    const jwt = `${b64({ alg: "HS256" })}.${b64({ sub: "u1" })}.c2ln`;
    const { authorization } = sanitizeHeaders({ authorization: `Bearer ${jwt}` });
    expect(authorization).toBe(`Bearer ${jwt.replace(/\.c2ln$/, ".[SIGNATURE]")}`);
  });
});
