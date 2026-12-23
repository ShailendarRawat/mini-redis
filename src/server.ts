import net from "node:net";
import { parseCommand } from "./resp/parser.js";
import { error } from "./resp/encoder.js";
import { hooks } from "./commands/index.js";
import { Store } from "./store/store.js";
import { Aof } from "./aof.js";
import { createSession, handle } from "./session.js";

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    console.error(`${name} must be a non-negative integer, got "${raw}"`);
    process.exit(1);
  }
  return n;
}

const PORT = envInt("MINI_REDIS_PORT", 6380);
const AOF_PATH = process.env.MINI_REDIS_AOF ?? "appendonly.aof"; // "off" disables persistence
const REWRITE_MIN_SIZE = envInt("MINI_REDIS_AOF_REWRITE_MIN_SIZE", 64 * 1024 * 1024);
const REWRITE_PERCENT = envInt("MINI_REDIS_AOF_REWRITE_PERCENT", 100);

const store = new Store(); // one store shared by all clients
const aof =
  AOF_PATH === "off"
    ? null
    : new Aof(AOF_PATH, { minRewriteSize: REWRITE_MIN_SIZE, growthPercent: REWRITE_PERCENT });

if (aof) {
  const replayed = aof.load(store);
  console.log(`AOF: replayed ${replayed} commands from ${AOF_PATH}`);
  hooks.rewriteAof = () => {
    const { before, after } = aof.rewrite();
    return `AOF rewritten: ${before} -> ${after} bytes`;
  };
} else {
  console.log("AOF: disabled (data will not survive a restart)");
}

// Background cleanup of expired keys nobody has touched.
setInterval(() => store.sweep(), 1000).unref();

const server = net.createServer((socket) => {
  let pending: Buffer = Buffer.alloc(0);
  const session = createSession(); // this connection's own transaction state

  socket.on("data", (chunk) => {
    pending = Buffer.concat([pending, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
    while (true) {
      let result;
      try {
        result = parseCommand(pending);
      } catch (e) {
        socket.write(error((e as Error).message));
        socket.end();
        return;
      }
      if (!result) break;
      pending = pending.subarray(result.consumed);
      if (result.args.length === 0) continue;

      // Logging to the AOF happens inside handle, before the reply is returned.
      const reply = handle(result.args, store, session, (a, r, s) => aof?.log(a, r, s));
      socket.write(reply);
    }
  });

  socket.on("error", (err) => console.error("socket error:", err.message));
});

function shutdown() {
  console.log("shutting down...");
  server.close();
  aof?.close(); // flush to disk
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(PORT, () => console.log(`mini-redis listening on port ${PORT}`));
