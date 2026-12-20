import { Store } from "../store/store.js";
import { simple, error, bulk, integer } from "../resp/encoder.js";

type Handler = (args: string[], store: Store) => string;

const wrongArgs = (cmd: string) =>
  error(`wrong number of arguments for '${cmd.toLowerCase()}' command`);

const handlers = new Map<string, Handler>([
  ["PING", (args) => {
    if (args.length > 2) return wrongArgs("PING");
    return args[1] !== undefined ? bulk(args[1]) : simple("PONG");
  }],

  ["ECHO", (args) => (args.length !== 2 ? wrongArgs("ECHO") : bulk(args[1]!))],

  ["SET", (args, store) => {
    if (args.length !== 3) return wrongArgs("SET");
    store.set(args[1]!, args[2]!);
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
]);

export function execute(args: string[], store: Store): string {
  const name = args[0]!.toUpperCase();
  const handler = handlers.get(name);
  if (!handler) return error(`unknown command '${args[0]}'`);
  return handler(args, store);
}
