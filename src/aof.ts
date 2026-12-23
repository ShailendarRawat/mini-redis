import fs from "node:fs";
import { dirname } from "node:path";
import { Store } from "./store/store.js";
import { execute } from "./commands/index.js";
import { parseCommand } from "./resp/parser.js";
import { command } from "./resp/encoder.js";

const WRITE_COMMANDS = new Set([
  "SET", "DEL", "EXPIRE", "PEXPIREAT", "PERSIST",
  "LPUSH", "RPUSH", "LPOP", "RPOP",
  "HSET", "HDEL", "SADD", "SREM",
  "INCR", "DECR", "INCRBY", "DECRBY", "FLUSHALL",
]);

export type AofOptions = {
  minRewriteSize?: number; // never auto-rewrite a log smaller than this (bytes)
  growthPercent?: number; // and only once it has grown by this much since the last rewrite
};

// Best effort: makes the rename itself durable. Not every platform can open a directory.
function syncDir(dir: string): void {
  try {
    const fd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // ignore
  }
}

export class Aof {
  private fd: number | null = null;
  private store: Store | null = null;
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  private size = 0; // current file size in bytes
  private baseSize = 0; // size right after startup or after the last rewrite
  private retryAt = 0; // after a failed automatic rewrite, wait until this time
  private readonly minRewriteSize: number;
  private readonly growthPercent: number;

  constructor(readonly path: string, opts: AofOptions = {}) {
    this.minRewriteSize = opts.minRewriteSize ?? 64 * 1024 * 1024;
    this.growthPercent = opts.growthPercent ?? 100;
  }

  private get tmpPath(): string {
    return this.path + ".rewrite.tmp";
  }

  // Rebuilds the store from the file, drops a torn tail, then opens the file
  // for appending. Returns how many commands were replayed.
  load(store: Store): number {
    this.store = store;
    try {
      fs.rmSync(this.tmpPath, { force: true }); // leftover of a rewrite that crashed
    } catch {
      // ignore
    }

    let count = 0;
    if (fs.existsSync(this.path)) {
      const buf = fs.readFileSync(this.path);
      let pos = 0;
      while (pos < buf.length) {
        let r;
        try {
          r = parseCommand(buf.subarray(pos));
        } catch {
          break;
        }
        if (!r) break;
        if (r.args.length > 0) execute(r.args, store);
        pos += r.consumed;
        count++;
      }
      if (pos < buf.length) {
        console.warn(`AOF: ignoring ${buf.length - pos} bytes of incomplete or corrupt data at the end`);
        fs.truncateSync(this.path, pos);
      }
    }
    this.fd = fs.openSync(this.path, "a");
    this.size = fs.fstatSync(this.fd).size;
    this.baseSize = this.size;
    this.timer = setInterval(() => {
      this.sync();
      this.maybeRewrite();
    }, 1000);
    this.timer.unref();
    return count;
  }

  // Call after a command has run. Logs it only if it was a successful write.
  log(args: string[], reply: string, store: Store): void {
    if (this.fd === null || reply.startsWith("-")) return;
    const name = args[0]!.toUpperCase();
    if (!WRITE_COMMANDS.has(name)) return;
    const key = args[1]!;
    const entries: string[][] = [];

    if (name === "SET") {
      entries.push(["SET", key, args[2]!]);
      if (args.length === 5) {
        // Relative TTL (EX/PX) becomes an absolute timestamp.
        const at = store.expiresAtMs(key);
        entries.push(at !== null ? ["PEXPIREAT", key, String(at)] : ["DEL", key]);
      }
    } else if (name === "EXPIRE") {
      if (reply === ":0\r\n") return; // key did not exist, nothing changed
      const at = store.expiresAtMs(key);
      entries.push(at !== null ? ["PEXPIREAT", key, String(at)] : ["DEL", key]);
    } else {
      entries.push(args);
    }

    this.size += fs.writeSync(this.fd, entries.map(command).join(""));
    this.dirty = true;
  }

  // Replaces the log with a minimal one that rebuilds the current data.
  // Runs synchronously, so no command can run in the middle of it.
  rewrite(): { before: number; after: number } {
    if (this.fd === null || this.store === null) throw new Error("AOF is not open");
    const before = this.size;
    const tmp = this.tmpPath;

    fs.rmSync(tmp, { force: true });
    const newFd = fs.openSync(tmp, "a");
    let after = 0;
    try {
      let buf = "";
      for (const cmd of this.store.dump()) {
        buf += command(cmd);
        if (buf.length >= 1 << 20) {
          after += fs.writeSync(newFd, buf);
          buf = "";
        }
      }
      if (buf) after += fs.writeSync(newFd, buf);
      fs.fsyncSync(newFd); // the new log is on disk before it replaces the old one
      fs.renameSync(tmp, this.path); // atomic: the path is either the old log or the new one
    } catch (e) {
      fs.closeSync(newFd);
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    syncDir(dirname(this.path));

    // The open handle follows the file through the rename, so it becomes the new log handle.
    const oldFd = this.fd;
    this.fd = newFd;
    fs.closeSync(oldFd);
    this.size = after;
    this.baseSize = after;
    this.dirty = false;
    return { before, after };
  }

  // Rewrites automatically once the log is big enough and has grown enough since the last rewrite.
  maybeRewrite(): boolean {
    if (this.fd === null) return false;
    if (this.size < this.minRewriteSize) return false;
    if (this.baseSize > 0 && this.size < this.baseSize * (1 + this.growthPercent / 100)) return false;
    if (Date.now() < this.retryAt) return false;
    try {
      const { before, after } = this.rewrite();
      console.log(`AOF: rewrote log, ${before} -> ${after} bytes`);
      return true;
    } catch (e) {
      this.retryAt = Date.now() + 60_000;
      console.error(`AOF: rewrite failed (${(e as Error).message}); will retry in 60s`);
      return false;
    }
  }

  // Forces buffered data to disk.
  sync(): void {
    if (this.fd !== null && this.dirty) {
      fs.fsyncSync(this.fd);
      this.dirty = false;
    }
  }

  close(): void {
    this.sync();
    if (this.timer) clearInterval(this.timer);
    if (this.fd !== null) fs.closeSync(this.fd);
    this.timer = null;
    this.fd = null;
  }
}
