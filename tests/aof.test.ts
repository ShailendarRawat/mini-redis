import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Aof } from "../src/aof.js";
import { Store } from "../src/store/store.js";
import { execute } from "../src/commands/index.js";

const dirs: string[] = [];

function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mini-redis-aof-"));
  dirs.push(dir);
  return path.join(dir, "test.aof");
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

// Runs a command and logs it, like the server does.
function run(aof: Aof, store: Store, ...args: string[]): string {
  const reply = execute(args, store);
  aof.log(args, reply, store);
  return reply;
}

// Simulates a restart: a fresh store rebuilt from the same file.
function restart(file: string, now?: () => number) {
  const store = new Store(now);
  const aof = new Aof(file);
  const replayed = aof.load(store);
  return { store, aof, replayed };
}

describe("AOF persistence", () => {
  it("restores all data types after a restart", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "name", "Shailendar");
    run(a.aof, a.store, "RPUSH", "l", "x", "y");
    run(a.aof, a.store, "HSET", "h", "f", "v");
    run(a.aof, a.store, "SADD", "s", "m");
    a.aof.close();

    const b = restart(file);
    expect(b.replayed).toBe(4);
    expect(execute(["GET", "name"], b.store)).toBe("$10\r\nShailendar\r\n");
    expect(execute(["LLEN", "l"], b.store)).toBe(":2\r\n");
    expect(execute(["HGET", "h", "f"], b.store)).toBe("$1\r\nv\r\n");
    expect(execute(["SISMEMBER", "s", "m"], b.store)).toBe(":1\r\n");
    b.aof.close();
  });

  it("does not log reads or failed commands", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "a", "1");
    run(a.aof, a.store, "GET", "a");
    run(a.aof, a.store, "SET", "onlykey");
    run(a.aof, a.store, "LPUSH", "a", "x");
    a.aof.close();
    expect(fs.readFileSync(file, "utf8")).toBe("*3\r\n$3\r\nSET\r\n$1\r\na\r\n$1\r\n1\r\n");
  });

  it("stores TTLs as absolute timestamps", () => {
    const file = tmpFile();
    let t = 1000;
    const a = restart(file, () => t);
    run(a.aof, a.store, "SET", "k", "v", "EX", "10");
    a.aof.close();
    expect(fs.readFileSync(file, "utf8")).toContain("PEXPIREAT");

    t = 5000; // restart 4 seconds later
    const b = restart(file, () => t);
    expect(b.store.ttlMs("k")).toBe(6000); // not a fresh 10 seconds
    t = 11000;
    expect(execute(["GET", "k"], b.store)).toBe("$-1\r\n");
    b.aof.close();
  });

  it("a key that expired while the server was down stays gone", () => {
    const file = tmpFile();
    let t = 1000;
    const a = restart(file, () => t);
    run(a.aof, a.store, "SET", "k", "v", "EX", "10");
    a.aof.close();

    t = 20000;
    const b = restart(file, () => t);
    expect(execute(["GET", "k"], b.store)).toBe("$-1\r\n");
    b.aof.close();
  });

  it("replays DEL and EXPIRE 0 as deletions", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "a", "1");
    run(a.aof, a.store, "SET", "b", "2");
    run(a.aof, a.store, "DEL", "a");
    run(a.aof, a.store, "EXPIRE", "b", "0");
    a.aof.close();

    const b = restart(file);
    expect(b.replayed).toBe(4);
    expect(execute(["GET", "a"], b.store)).toBe("$-1\r\n");
    expect(execute(["GET", "b"], b.store)).toBe("$-1\r\n");
    b.aof.close();
  });

  it("ignores and truncates a half-written command at the end", () => {
    const file = tmpFile();
    fs.writeFileSync(
      file,
      "*3\r\n$3\r\nSET\r\n$1\r\na\r\n$1\r\n1\r\n" + "*3\r\n$3\r\nSET\r\n$1\r\nb\r\n$1"
    );
    const a = restart(file);
    expect(a.replayed).toBe(1);
    expect(execute(["GET", "a"], a.store)).toBe("$1\r\n1\r\n");
    expect(execute(["GET", "b"], a.store)).toBe("$-1\r\n");
    run(a.aof, a.store, "SET", "c", "3");
    a.aof.close();

    // The new command must not be glued onto the torn bytes.
    const b = restart(file);
    expect(execute(["GET", "a"], b.store)).toBe("$1\r\n1\r\n");
    expect(execute(["GET", "c"], b.store)).toBe("$1\r\n3\r\n");
    expect(execute(["GET", "b"], b.store)).toBe("$-1\r\n");
    b.aof.close();
  });
});

describe("PEXPIREAT", () => {
  it("a time in the past removes the key; a missing key returns 0", () => {
    const s = new Store(() => 5000);
    execute(["SET", "a", "1"], s);
    expect(execute(["PEXPIREAT", "a", "1000"], s)).toBe(":1\r\n");
    expect(execute(["GET", "a"], s)).toBe("$-1\r\n");
    expect(execute(["PEXPIREAT", "nope", "9999"], s)).toBe(":0\r\n");
  });
});
