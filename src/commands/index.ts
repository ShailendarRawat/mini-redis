import { Store } from "../store/store.js";
import { simple, error, bulk, integer } from "../resp/encoder.js";

type Handler = (args: string[], store: Store) => string;

const wrongArgs = (cmd: string) =>
  error(`wrong number of arguments for '${cmd.toLowerCase()}' command`);

const NOT_INT = "value is not an integer or out of range";

const handlers = new Map<string, Handler>([
  ["PING", (args) => {
    if (args.length > 2) return wrongArgs("PING");
    return args[1] !== undefined ? bulk(args[1]) : simple("PONG");
  }],

  ["ECHO", (args) => (args.length !== 2 ? wrongArgs("ECHO") : bulk(args[1]!))],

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

  ["EXPIRE", (args, store) => {
    if (args.length !== 3) return wrongArgs("EXPIRE");
    const n = Number(args[2]);
    if (!Number.isInteger(n)) return error(NOT_INT);
    if (n <= 0) return integer(store.del(args[1]!) ? 1 : 0); // like Redis: deletes the key
    return integer(store.expire(args[1]!, n * 1000) ? 1 : 0);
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
]);

export function execute(args: string[], store: Store): string {
  const name = args[0]!.toUpperCase();
  const handler = handlers.get(name);
  if (!handler) return error(`unknown command '${args[0]}'`);
  return handler(args, store);
}
