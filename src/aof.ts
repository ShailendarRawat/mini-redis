import fs from "node:fs";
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

export class Aof {
  private fd: number | null = null;
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(readonly path: string) {}

  // Rebuilds the store from the file, drops a torn tail, then opens the file
  // for appending. Returns how many commands were replayed.
  load(store: Store): number {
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
    this.timer = setInterval(() => this.sync(), 1000);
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

    fs.writeSync(this.fd, entries.map(command).join(""));
    this.dirty = true;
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
