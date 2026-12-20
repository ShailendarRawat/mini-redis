import { describe, it, expect } from "vitest";
import { Store } from "../src/store/store.js";
import { execute } from "../src/commands/index.js";

const run = (s: Store, ...args: string[]) => execute(args, s);

describe("lists", () => {
  it("LPUSH pushes each value to the head, so the order reverses", () => {
    const s = new Store();
    expect(run(s, "LPUSH", "l", "a", "b", "c")).toBe(":3\r\n");
    expect(run(s, "LRANGE", "l", "0", "-1")).toBe("*3\r\n$1\r\nc\r\n$1\r\nb\r\n$1\r\na\r\n");
  });

  it("RPUSH, pops, and an emptied list is deleted", () => {
    const s = new Store();
    expect(run(s, "RPUSH", "r", "a", "b")).toBe(":2\r\n");
    expect(run(s, "LRANGE", "r", "0", "-1")).toBe("*2\r\n$1\r\na\r\n$1\r\nb\r\n");
    expect(run(s, "LPOP", "r")).toBe("$1\r\na\r\n");
    expect(run(s, "RPOP", "r")).toBe("$1\r\nb\r\n");
    expect(run(s, "EXISTS", "r")).toBe(":0\r\n");
    expect(run(s, "LPOP", "r")).toBe("$-1\r\n");
  });

  it("LRANGE handles negative and out-of-range indexes", () => {
    const s = new Store();
    run(s, "RPUSH", "l", "a", "b", "c", "d");
    expect(run(s, "LRANGE", "l", "-2", "-1")).toBe("*2\r\n$1\r\nc\r\n$1\r\nd\r\n");
    expect(run(s, "LRANGE", "l", "5", "10")).toBe("*0\r\n");
  });

  it("LLEN of a missing key is 0", () => {
    expect(run(new Store(), "LLEN", "nope")).toBe(":0\r\n");
  });
});

describe("hashes", () => {
  it("HSET counts only new fields and HGET reads them", () => {
    const s = new Store();
    expect(run(s, "HSET", "h", "f", "1", "g", "2")).toBe(":2\r\n");
    expect(run(s, "HSET", "h", "f", "9")).toBe(":0\r\n");
    expect(run(s, "HGET", "h", "f")).toBe("$1\r\n9\r\n");
    expect(run(s, "HGET", "h", "nope")).toBe("$-1\r\n");
  });

  it("HGETALL returns fields and values in order", () => {
    const s = new Store();
    run(s, "HSET", "h", "f", "1", "g", "2");
    expect(run(s, "HGETALL", "h")).toBe("*4\r\n$1\r\nf\r\n$1\r\n1\r\n$1\r\ng\r\n$1\r\n2\r\n");
  });

  it("HDEL removes fields and an emptied hash is deleted", () => {
    const s = new Store();
    run(s, "HSET", "h", "f", "1", "g", "2");
    expect(run(s, "HDEL", "h", "f", "nope")).toBe(":1\r\n");
    expect(run(s, "HGET", "h", "f")).toBe("$-1\r\n");
    expect(run(s, "HDEL", "h", "g")).toBe(":1\r\n");
    expect(run(s, "EXISTS", "h")).toBe(":0\r\n");
  });
});

describe("sets", () => {
  it("SADD ignores duplicates and SISMEMBER checks membership", () => {
    const s = new Store();
    expect(run(s, "SADD", "s", "a", "b", "a")).toBe(":2\r\n");
    expect(run(s, "SISMEMBER", "s", "a")).toBe(":1\r\n");
    expect(run(s, "SISMEMBER", "s", "z")).toBe(":0\r\n");
  });

  it("SREM and SMEMBERS", () => {
    const s = new Store();
    run(s, "SADD", "s", "a", "b");
    expect(run(s, "SMEMBERS", "s")).toBe("*2\r\n$1\r\na\r\n$1\r\nb\r\n");
    expect(run(s, "SREM", "s", "a", "nope")).toBe(":1\r\n");
    expect(run(s, "SMEMBERS", "s")).toBe("*1\r\n$1\r\nb\r\n");
  });
});

describe("types", () => {
  it("returns WRONGTYPE when the kind does not match", () => {
    const s = new Store();
    run(s, "SET", "str", "x");
    run(s, "LPUSH", "list", "a");
    expect(run(s, "LPUSH", "str", "a")).toMatch(/^-WRONGTYPE/);
    expect(run(s, "GET", "list")).toMatch(/^-WRONGTYPE/);
    expect(run(s, "HSET", "list", "f", "v")).toMatch(/^-WRONGTYPE/);
    expect(run(s, "SADD", "str", "a")).toMatch(/^-WRONGTYPE/);
  });

  it("TYPE reports the kind of a key", () => {
    const s = new Store();
    run(s, "SET", "a", "1");
    run(s, "RPUSH", "b", "x");
    expect(run(s, "TYPE", "a")).toBe("+string\r\n");
    expect(run(s, "TYPE", "b")).toBe("+list\r\n");
    expect(run(s, "TYPE", "nope")).toBe("+none\r\n");
  });

  it("SET overwrites a key of any kind", () => {
    const s = new Store();
    run(s, "LPUSH", "k", "a");
    expect(run(s, "SET", "k", "v")).toBe("+OK\r\n");
    expect(run(s, "GET", "k")).toBe("$1\r\nv\r\n");
  });

  it("collections can expire too", () => {
    let t = 0;
    const s = new Store(() => t);
    run(s, "LPUSH", "k", "a");
    run(s, "EXPIRE", "k", "10");
    t = 10000;
    expect(run(s, "EXISTS", "k")).toBe(":0\r\n");
  });
});
