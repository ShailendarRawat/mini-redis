import { describe, it, expect } from "vitest";
import { Store } from "../src/store/store.js";
import { execute } from "../src/commands/index.js";

const run = (s: Store, ...args: string[]) => execute(args, s);

describe("counters", () => {
  it("INCR creates the key at 1 and DECR counts down", () => {
    const s = new Store();
    expect(run(s, "INCR", "n")).toBe(":1\r\n");
    expect(run(s, "INCR", "n")).toBe(":2\r\n");
    expect(run(s, "DECR", "n")).toBe(":1\r\n");
    expect(run(s, "DECR", "fresh")).toBe(":-1\r\n");
    expect(run(s, "GET", "n")).toBe("$1\r\n1\r\n");
  });

  it("INCRBY and DECRBY take a step", () => {
    const s = new Store();
    expect(run(s, "INCRBY", "n", "10")).toBe(":10\r\n");
    expect(run(s, "DECRBY", "n", "3")).toBe(":7\r\n");
    expect(run(s, "INCRBY", "n", "-7")).toBe(":0\r\n");
  });

  it("rejects values that are not integers", () => {
    const s = new Store();
    run(s, "SET", "w", "hello");
    run(s, "SET", "f", "1.5");
    expect(run(s, "INCR", "w")).toBe("-ERR value is not an integer or out of range\r\n");
    expect(run(s, "INCR", "f")).toBe("-ERR value is not an integer or out of range\r\n");
  });

  it("returns WRONGTYPE for a list", () => {
    const s = new Store();
    run(s, "RPUSH", "l", "a");
    expect(run(s, "INCR", "l")).toMatch(/^-WRONGTYPE/);
  });

  it("rejects a bad increment argument", () => {
    const s = new Store();
    expect(run(s, "INCRBY", "n", "abc")).toBe("-ERR value is not an integer or out of range\r\n");
    expect(run(s, "INCRBY", "n", "1.5")).toBe("-ERR value is not an integer or out of range\r\n");
  });

  it("keeps the TTL of the key", () => {
    const s = new Store(() => 0);
    run(s, "SET", "k", "5", "EX", "10");
    expect(run(s, "INCR", "k")).toBe(":6\r\n");
    expect(run(s, "TTL", "k")).toBe(":10\r\n");
  });

  it("errors instead of going past the safe integer range", () => {
    const s = new Store();
    run(s, "SET", "k", "9007199254740991");
    expect(run(s, "INCR", "k")).toBe("-ERR increment or decrement would overflow\r\n");
    expect(run(s, "GET", "k")).toBe("$16\r\n9007199254740991\r\n");
  });
});

describe("KEYS, DBSIZE, FLUSHALL, INFO", () => {
  it("KEYS matches * and ? patterns", () => {
    const s = new Store();
    run(s, "SET", "user:1", "a");
    run(s, "SET", "user:2", "b");
    run(s, "SET", "other", "c");
    expect(run(s, "KEYS", "user:*")).toBe("*2\r\n$6\r\nuser:1\r\n$6\r\nuser:2\r\n");
    expect(run(s, "KEYS", "user:?")).toBe("*2\r\n$6\r\nuser:1\r\n$6\r\nuser:2\r\n");
    expect(run(s, "KEYS", "*")).toMatch(/^\*3\r\n/);
    expect(run(s, "KEYS", "nope*")).toBe("*0\r\n");
  });

  it("treats regex characters in a pattern as literals", () => {
    const s = new Store();
    run(s, "SET", "a.b", "1");
    run(s, "SET", "axb", "2");
    expect(run(s, "KEYS", "a.b")).toBe("*1\r\n$3\r\na.b\r\n");
  });

  it("KEYS and DBSIZE skip expired keys", () => {
    let t = 0;
    const s = new Store(() => t);
    run(s, "SET", "a", "1", "EX", "5");
    run(s, "SET", "b", "2");
    expect(run(s, "DBSIZE")).toBe(":2\r\n");
    t = 5000;
    expect(run(s, "KEYS", "*")).toBe("*1\r\n$1\r\nb\r\n");
    expect(run(s, "DBSIZE")).toBe(":1\r\n");
  });

  it("FLUSHALL removes everything", () => {
    const s = new Store();
    run(s, "SET", "a", "1");
    run(s, "RPUSH", "l", "x");
    expect(run(s, "FLUSHALL")).toBe("+OK\r\n");
    expect(run(s, "DBSIZE")).toBe(":0\r\n");
  });

  it("INFO reports the number of keys", () => {
    const s = new Store();
    run(s, "SET", "a", "1");
    run(s, "SET", "b", "2");
    const reply = run(s, "INFO");
    expect(reply).toContain("keys:2");
    expect(reply).toContain("mini_redis_version:");
  });
});
