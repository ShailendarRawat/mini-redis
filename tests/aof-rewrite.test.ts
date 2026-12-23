import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Aof, type AofOptions } from "../src/aof.js";
import { Store } from "../src/store/store.js";
import { execute, hooks } from "../src/commands/index.js";

const dirs: string[] = [];

function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mini-redis-rewrite-"));
  dirs.push(dir);
  return path.join(dir, "test.aof");
}

afterEach(() => {
  hooks.rewriteAof = null;
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

// Runs a command and logs it, like the server does.
function run(aof: Aof, store: Store, ...args: string[]): string {
  const reply = execute(args, store);
  aof.log(args, reply, store);
  return reply;
}

// Simulates a restart: a fresh store rebuilt from the same file.
function restart(file: string, now?: () => number, opts?: AofOptions) {
  const store = new Store(now);
  const aof = new Aof(file, opts);
  const replayed = aof.load(store);
  return { store, aof, replayed };
}

describe("AOF rewrite", () => {
  it("shrinks the log and keeps the data", () => {
    const file = tmpFile();
    const a = restart(file);
    for (let i = 0; i < 500; i++) run(a.aof, a.store, "INCR", "n");
    run(a.aof, a.store, "SET", "name", "Shailendar");
    const { before, after } = a.aof.rewrite();
    expect(after).toBeLessThan(before / 10);
    expect(fs.statSync(file).size).toBe(after); // the size bookkeeping matches the real file
    a.aof.close();

    const b = restart(file);
    expect(b.replayed).toBe(2);
    expect(execute(["GET", "n"], b.store)).toBe("$3\r\n500\r\n");
    expect(execute(["GET", "name"], b.store)).toBe("$10\r\nShailendar\r\n");
    b.aof.close();
  });

  it("keeps every data type", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "s", "v");
    run(a.aof, a.store, "RPUSH", "l", "x", "y", "z");
    run(a.aof, a.store, "HSET", "h", "f", "1", "g", "2");
    run(a.aof, a.store, "SADD", "st", "a", "b");
    a.aof.rewrite();
    a.aof.close();

    const b = restart(file);
    expect(b.replayed).toBe(4);
    expect(execute(["GET", "s"], b.store)).toBe("$1\r\nv\r\n");
    expect(execute(["LRANGE", "l", "0", "-1"], b.store)).toBe("*3\r\n$1\r\nx\r\n$1\r\ny\r\n$1\r\nz\r\n");
    expect(execute(["HGETALL", "h"], b.store)).toBe("*4\r\n$1\r\nf\r\n$1\r\n1\r\n$1\r\ng\r\n$1\r\n2\r\n");
    expect(execute(["SMEMBERS", "st"], b.store)).toBe("*2\r\n$1\r\na\r\n$1\r\nb\r\n");
    b.aof.close();
  });

  it("keeps TTLs as absolute times", () => {
    const file = tmpFile();
    let t = 1000;
    const a = restart(file, () => t);
    run(a.aof, a.store, "SET", "k", "v", "EX", "10"); // expires at 11000
    t = 3000;
    a.aof.rewrite();
    a.aof.close();
    expect(fs.readFileSync(file, "utf8")).toContain("11000");

    t = 5000;
    const b = restart(file, () => t);
    expect(b.store.ttlMs("k")).toBe(6000); // not a fresh 10 seconds
    b.aof.close();
  });

  it("drops keys that have already expired", () => {
    const file = tmpFile();
    let t = 1000;
    const a = restart(file, () => t);
    run(a.aof, a.store, "SET", "gone", "x", "EX", "10");
    run(a.aof, a.store, "SET", "keep", "y");
    t = 20000;
    a.aof.rewrite();
    a.aof.close();

    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain("keep");
    expect(text).not.toContain("gone");
    expect(text).not.toContain("PEXPIREAT");

    const b = restart(file, () => t);
    expect(b.replayed).toBe(1);
    expect(execute(["GET", "keep"], b.store)).toBe("$1\r\ny\r\n");
    b.aof.close();
  });

  it("appends new writes to the new log after a rewrite", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "a", "1");
    run(a.aof, a.store, "SET", "b", "2");
    a.aof.rewrite();
    run(a.aof, a.store, "SET", "c", "3");
    a.aof.close();

    const b = restart(file);
    expect(b.replayed).toBe(3);
    expect(execute(["GET", "a"], b.store)).toBe("$1\r\n1\r\n");
    expect(execute(["GET", "b"], b.store)).toBe("$1\r\n2\r\n");
    expect(execute(["GET", "c"], b.store)).toBe("$1\r\n3\r\n");
    b.aof.close();
  });

  it("deletes a leftover temp file from a crashed rewrite at startup", () => {
    const file = tmpFile();
    fs.writeFileSync(file + ".rewrite.tmp", "garbage from a crashed rewrite");
    const a = restart(file);
    expect(fs.existsSync(file + ".rewrite.tmp")).toBe(false);
    run(a.aof, a.store, "SET", "a", "1");
    a.aof.rewrite();
    a.aof.close();

    const b = restart(file);
    expect(execute(["GET", "a"], b.store)).toBe("$1\r\n1\r\n");
    b.aof.close();
  });

  it("a failed rewrite leaves the old log intact and usable", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "a", "1");
    fs.mkdirSync(file + ".rewrite.tmp"); // a directory in the way makes the rewrite fail
    expect(() => a.aof.rewrite()).toThrow();
    run(a.aof, a.store, "SET", "b", "2"); // the old log is still being written
    a.aof.close();
    fs.rmdirSync(file + ".rewrite.tmp");

    const b = restart(file);
    expect(b.replayed).toBe(2);
    expect(execute(["GET", "a"], b.store)).toBe("$1\r\n1\r\n");
    expect(execute(["GET", "b"], b.store)).toBe("$1\r\n2\r\n");
    b.aof.close();
  });

  it("auto-rewrites only past the size and growth thresholds", () => {
    const file = tmpFile();
    const a = restart(file, undefined, { minRewriteSize: 500, growthPercent: 100 });
    run(a.aof, a.store, "SET", "n", "0");
    expect(a.aof.maybeRewrite()).toBe(false); // too small

    for (let i = 0; i < 60; i++) run(a.aof, a.store, "INCR", "n");
    expect(a.aof.maybeRewrite()).toBe(true);
    expect(fs.statSync(file).size).toBeLessThan(100);
    expect(a.aof.maybeRewrite()).toBe(false); // nothing new to compact

    for (let i = 0; i < 100; i++) run(a.aof, a.store, "INCR", "n");
    expect(a.aof.maybeRewrite()).toBe(true); // grew past double the last size
    a.aof.close();

    const b = restart(file);
    expect(execute(["GET", "n"], b.store)).toBe("$3\r\n160\r\n");
    b.aof.close();
  });
});

describe("Store.dump", () => {
  it("rebuilds an identical dataset, in chunks", () => {
    const a = new Store(() => 1000);
    execute(["SET", "s", "v"], a);
    execute(["RPUSH", "l", ...Array.from({ length: 1200 }, (_, i) => `item${i}`)], a);
    execute(["HSET", "h", ...Array.from({ length: 600 }, (_, i) => [`f${i}`, `v${i}`]).flat()], a);
    execute(["SADD", "st", ...Array.from({ length: 700 }, (_, i) => `m${i}`)], a);
    execute(["SET", "t", "x", "EX", "10"], a);

    const cmds = [...a.dump()];
    expect(cmds.filter((c) => c[0] === "RPUSH")).toHaveLength(3); // 500 + 500 + 200
    expect(cmds.filter((c) => c[0] === "HSET")).toHaveLength(2); // 500 + 100 fields
    expect(cmds.filter((c) => c[0] === "SADD")).toHaveLength(2); // 500 + 200

    const b = new Store(() => 1000);
    for (const cmd of cmds) execute(cmd, b);
    expect(b.dbsize()).toBe(5);
    expect(b.lrange("l", 0, -1)).toEqual(a.lrange("l", 0, -1));
    expect(b.hgetall("h")).toEqual(a.hgetall("h"));
    expect(b.smembers("st")).toEqual(a.smembers("st"));
    expect(b.ttlMs("t")).toBe(10000);
  });
});

describe("REWRITEAOF command", () => {
  it("runs the rewrite hook and reports its result", () => {
    hooks.rewriteAof = () => "AOF rewritten: 100 -> 10 bytes";
    expect(execute(["REWRITEAOF"], new Store())).toBe("+AOF rewritten: 100 -> 10 bytes\r\n");
  });

  it("errors when persistence is disabled", () => {
    expect(execute(["REWRITEAOF"], new Store())).toBe("-ERR AOF persistence is disabled\r\n");
  });

  it("reports a failed rewrite as an error instead of crashing", () => {
    hooks.rewriteAof = () => {
      throw new Error("disk full\nsecond line");
    };
    expect(execute(["REWRITEAOF"], new Store())).toBe("-ERR AOF rewrite failed: disk full second line\r\n");
  });

  it("rejects extra arguments", () => {
    expect(execute(["REWRITEAOF", "now"], new Store())).toBe(
      "-ERR wrong number of arguments for 'rewriteaof' command\r\n"
    );
  });
});
