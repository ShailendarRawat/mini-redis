import { Store, WrongTypeError, NotIntegerError, parseInteger } from "../store/store.js";
import { simple, error, bulk, integer, array, wrongType } from "../resp/encoder.js";

type Handler = (args: string[], store: Store) => string;

const wrongArgs = (cmd: string) =>
  error(`wrong number of arguments for '${cmd.toLowerCase()}' command`);

const NOT_INT = "value is not an integer or out of range";

// Server-level actions the command table cannot reach on its own. server.ts fills these in at startup.
export const hooks: { rewriteAof: (() => string) | null } = { rewriteAof: null };

const handlers = new Map<string, Handler>([
  // ---------- connection ----------
  ["PING", (args) => {
    if (args.length > 2) return wrongArgs("PING");
    return args[1] !== undefined ? bulk(args[1]) : simple("PONG");
  }],

  ["ECHO", (args) => (args.length !== 2 ? wrongArgs("ECHO") : bulk(args[1]!))],

  // ---------- strings ----------
  ["SET", (args, store) => {
    if (args.length < 3) return wrongArgs("SET");
    let ttlMs: number | undefined;
    if (args.length === 5) {
      const opt = args[3]!.toUpperCase();
      const n = Number(args[4]);
      if (opt !== "EX" && opt !== "PX") return error("syntax error");
      if (!Number.isInteger(n)) return error(NOT_INT);
      if (n <= 0) return error("invalid expire time in 'set' command");
      ttlMs = opt === "EX" ? n * 1000 : n;
    } else if (args.length !== 3) {
      return error("syntax error");
    }
    store.set(args[1]!, args[2]!, ttlMs);
    return simple("OK");
  }],

  ["GET", (args, store) => {
    if (args.length !== 2) return wrongArgs("GET");
    return bulk(store.get(args[1]!));
  }],

  // ---------- generic ----------
  ["DEL", (args, store) => {
    if (args.length < 2) return wrongArgs("DEL");
    let count = 0;
    for (const key of args.slice(1)) if (store.del(key)) count++;
    return integer(count);
  }],

  ["EXISTS", (args, store) => {
    if (args.length < 2) return wrongArgs("EXISTS");
    let count = 0;
    for (const key of args.slice(1)) if (store.has(key)) count++;
    return integer(count);
  }],

  ["TYPE", (args, store) => {
    if (args.length !== 2) return wrongArgs("TYPE");
    return simple(store.type(args[1]!));
  }],

  ["EXPIRE", (args, store) => {
    if (args.length !== 3) return wrongArgs("EXPIRE");
    const n = Number(args[2]);
    if (!Number.isInteger(n)) return error(NOT_INT);
    if (n <= 0) return integer(store.del(args[1]!) ? 1 : 0); // like Redis: deletes the key
    return integer(store.expire(args[1]!, n * 1000) ? 1 : 0);
  }],

  ["PEXPIREAT", (args, store) => {
    if (args.length !== 3) return wrongArgs("PEXPIREAT");
    const at = Number(args[2]);
    if (!Number.isInteger(at)) return error(NOT_INT);
    return integer(store.expireAt(args[1]!, at) ? 1 : 0);
  }],

  // ---------- counters ----------
  ["INCR", (args, store) =>
    args.length !== 2 ? wrongArgs("INCR") : integer(store.incrBy(args[1]!, 1))],

  ["DECR", (args, store) =>
    args.length !== 2 ? wrongArgs("DECR") : integer(store.incrBy(args[1]!, -1))],

  ["INCRBY", (args, store) => {
    if (args.length !== 3) return wrongArgs("INCRBY");
    const n = parseInteger(args[2]!);
    if (n === null) return error(NOT_INT);
    return integer(store.incrBy(args[1]!, n));
  }],

  ["DECRBY", (args, store) => {
    if (args.length !== 3) return wrongArgs("DECRBY");
    const n = parseInteger(args[2]!);
    if (n === null) return error(NOT_INT);
    return integer(store.incrBy(args[1]!, -n));
  }],

  // ---------- keyspace and server ----------
  ["KEYS", (args, store) =>
    args.length !== 2 ? wrongArgs("KEYS") : array(store.keys(args[1]!))],

  ["DBSIZE", (args, store) =>
    args.length !== 1 ? wrongArgs("DBSIZE") : integer(store.dbsize())],

  ["FLUSHALL", (args, store) => {
    if (args.length !== 1) return wrongArgs("FLUSHALL");
    store.flushAll();
    return simple("OK");
  }],

  ["INFO", (_args, store) => {
    const lines = [
      "# Server",
      "mini_redis_version:0.1.0",
      `uptime_in_seconds:${Math.floor(process.uptime())}`,
      "",
      "# Keyspace",
      `keys:${store.dbsize()}`,
    ];
    return bulk(lines.join("\r\n") + "\r\n");
  }],

  ["REWRITEAOF", (args) => {
    if (args.length !== 1) return wrongArgs("REWRITEAOF");
    const rewrite = hooks.rewriteAof;
    if (!rewrite) return error("AOF persistence is disabled");
    try {
      return simple(rewrite());
    } catch (e) {
      return error(`AOF rewrite failed: ${(e as Error).message.replace(/[\r\n]+/g, " ")}`);
    }
  }],

  ["TTL", (args, store) => {
    if (args.length !== 2) return wrongArgs("TTL");
    const ms = store.ttlMs(args[1]!);
    return integer(ms < 0 ? ms : Math.round(ms / 1000));
  }],

  ["PERSIST", (args, store) => {
    if (args.length !== 2) return wrongArgs("PERSIST");
    return integer(store.persist(args[1]!) ? 1 : 0);
  }],

  // ---------- lists ----------
  ["LPUSH", (args, store) =>
    args.length < 3 ? wrongArgs("LPUSH") : integer(store.lpush(args[1]!, args.slice(2)))],

  ["RPUSH", (args, store) =>
    args.length < 3 ? wrongArgs("RPUSH") : integer(store.rpush(args[1]!, args.slice(2)))],

  ["LPOP", (args, store) =>
    args.length !== 2 ? wrongArgs("LPOP") : bulk(store.lpop(args[1]!))],

  ["RPOP", (args, store) =>
    args.length !== 2 ? wrongArgs("RPOP") : bulk(store.rpop(args[1]!))],

  ["LLEN", (args, store) =>
    args.length !== 2 ? wrongArgs("LLEN") : integer(store.llen(args[1]!))],

  ["LRANGE", (args, store) => {
    if (args.length !== 4) return wrongArgs("LRANGE");
    const start = Number(args[2]);
    const stop = Number(args[3]);
    if (!Number.isInteger(start) || !Number.isInteger(stop)) return error(NOT_INT);
    return array(store.lrange(args[1]!, start, stop));
  }],

  // ---------- hashes ----------
  ["HSET", (args, store) => {
    if (args.length < 4 || args.length % 2 !== 0) return wrongArgs("HSET");
    const pairs: [string, string][] = [];
    for (let i = 2; i < args.length; i += 2) pairs.push([args[i]!, args[i + 1]!]);
    return integer(store.hset(args[1]!, pairs));
  }],

  ["HGET", (args, store) =>
    args.length !== 3 ? wrongArgs("HGET") : bulk(store.hget(args[1]!, args[2]!))],

  ["HDEL", (args, store) =>
    args.length < 3 ? wrongArgs("HDEL") : integer(store.hdel(args[1]!, args.slice(2)))],

  ["HGETALL", (args, store) =>
    args.length !== 2 ? wrongArgs("HGETALL") : array(store.hgetall(args[1]!))],

  // ---------- sets ----------
  ["SADD", (args, store) =>
    args.length < 3 ? wrongArgs("SADD") : integer(store.sadd(args[1]!, args.slice(2)))],

  ["SREM", (args, store) =>
    args.length < 3 ? wrongArgs("SREM") : integer(store.srem(args[1]!, args.slice(2)))],

  ["SMEMBERS", (args, store) =>
    args.length !== 2 ? wrongArgs("SMEMBERS") : array(store.smembers(args[1]!))],

  ["SISMEMBER", (args, store) =>
    args.length !== 3 ? wrongArgs("SISMEMBER") : integer(store.sismember(args[1]!, args[2]!) ? 1 : 0)],
]);

export function execute(args: string[], store: Store): string {
  const name = args[0]!.toUpperCase();
  const handler = handlers.get(name);
  if (!handler) return error(`unknown command '${args[0]}'`);
  try {
    return handler(args, store);
  } catch (e) {
    if (e instanceof WrongTypeError) return wrongType();
    if (e instanceof NotIntegerError) return error(e.message);
    throw e;
  }
}

export function isKnownCommand(name: string): boolean {
  return handlers.has(name.toUpperCase());
}
