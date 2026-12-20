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

function run(aof: Aof, store: Store, ...args: string[]): string {
  const reply = execute(args, store);
  aof.log(args, reply, store);
  return reply;
}

function restart(file: string) {
  const store = new Store();
  const aof = new Aof(file);
  aof.load(store);
  return { store, aof };
}

describe("AOF with counters and FLUSHALL", () => {
  it("replays INCR, INCRBY and DECR to the same final value", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "INCR", "n");
    run(a.aof, a.store, "INCRBY", "n", "10");
    run(a.aof, a.store, "DECR", "n");
    a.aof.close();

    const b = restart(file);
    expect(execute(["GET", "n"], b.store)).toBe("$2\r\n10\r\n");
    b.aof.close();
  });

  it("replays FLUSHALL so old keys stay gone", () => {
    const file = tmpFile();
    const a = restart(file);
    run(a.aof, a.store, "SET", "a", "1");
    run(a.aof, a.store, "SET", "b", "2");
    run(a.aof, a.store, "FLUSHALL");
    run(a.aof, a.store, "SET", "c", "3");
    a.aof.close();

    const b = restart(file);
    expect(execute(["DBSIZE"], b.store)).toBe(":1\r\n");
    expect(execute(["GET", "a"], b.store)).toBe("$-1\r\n");
    expect(execute(["GET", "c"], b.store)).toBe("$1\r\n3\r\n");
    b.aof.close();
  });
});
