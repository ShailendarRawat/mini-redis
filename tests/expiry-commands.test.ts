import { describe, it, expect } from "vitest";
import { Store } from "../src/store/store.js";
import { execute } from "../src/commands/index.js";

const run = (s: Store, ...args: string[]) => execute(args, s);

describe("expiry commands", () => {
  it("SET with EX sets a TTL in seconds", () => {
    const s = new Store(() => 0);
    expect(run(s, "SET", "a", "1", "EX", "10")).toBe("+OK\r\n");
    expect(run(s, "TTL", "a")).toBe(":10\r\n");
  });

  it("SET with PX sets a TTL in milliseconds", () => {
    const s = new Store(() => 0);
    run(s, "SET", "a", "1", "px", "3000");
    expect(run(s, "TTL", "a")).toBe(":3\r\n");
  });

  it("SET with a bad option is a syntax error", () => {
    expect(run(new Store(), "SET", "a", "1", "ZZ", "5")).toBe("-ERR syntax error\r\n");
  });

  it("EXPIRE then TTL", () => {
    const s = new Store(() => 0);
    run(s, "SET", "a", "1");
    expect(run(s, "EXPIRE", "a", "30")).toBe(":1\r\n");
    expect(run(s, "TTL", "a")).toBe(":30\r\n");
    expect(run(s, "EXPIRE", "missing", "30")).toBe(":0\r\n");
  });

  it("TTL is -2 for missing keys and -1 without expiry", () => {
    const s = new Store();
    expect(run(s, "TTL", "nope")).toBe(":-2\r\n");
    run(s, "SET", "a", "1");
    expect(run(s, "TTL", "a")).toBe(":-1\r\n");
  });

  it("EXPIRE with 0 or less deletes the key", () => {
    const s = new Store();
    run(s, "SET", "a", "1");
    expect(run(s, "EXPIRE", "a", "0")).toBe(":1\r\n");
    expect(run(s, "GET", "a")).toBe("$-1\r\n");
  });

  it("PERSIST removes the TTL", () => {
    const s = new Store(() => 0);
    run(s, "SET", "a", "1", "EX", "10");
    expect(run(s, "PERSIST", "a")).toBe(":1\r\n");
    expect(run(s, "TTL", "a")).toBe(":-1\r\n");
  });
});
