import { Store } from "./store/store.js";
import { execute, isKnownCommand } from "./commands/index.js";
import { simple, error } from "./resp/encoder.js";

// State that belongs to one client connection.
export type Session = { queue: string[][] | null; dirty: boolean };

// Called after each command actually runs (used to write the AOF).
export type Logger = (args: string[], reply: string, store: Store) => void;

export const createSession = (): Session => ({ queue: null, dirty: false });

const wrongArgs = (cmd: string) =>
  error(`wrong number of arguments for '${cmd.toLowerCase()}' command`);

export function handle(
  args: string[],
  store: Store,
  session: Session,
  log: Logger = () => {}
): string {
  const name = args[0]!.toUpperCase();

  if (name === "MULTI") {
    if (args.length !== 1) return wrongArgs("MULTI");
    if (session.queue) return error("MULTI calls can not be nested");
    session.queue = [];
    session.dirty = false;
    return simple("OK");
  }

  if (name === "DISCARD") {
    if (args.length !== 1) return wrongArgs("DISCARD");
    if (!session.queue) return error("DISCARD without MULTI");
    session.queue = null;
    session.dirty = false;
    return simple("OK");
  }

  if (name === "EXEC") {
    if (args.length !== 1) return wrongArgs("EXEC");
    const queue = session.queue;
    if (!queue) return error("EXEC without MULTI");
    const dirty = session.dirty;
    session.queue = null;
    session.dirty = false;
    if (dirty) return "-EXECABORT Transaction discarded because of previous errors.\r\n";

    // Runs all queued commands back to back. Nothing else can run in between.
    let out = `*${queue.length}\r\n`;
    for (const cmd of queue) {
      const reply = execute(cmd, store);
      log(cmd, reply, store);
      out += reply;
    }
    return out;
  }

  if (session.queue) {
    if (!isKnownCommand(name)) {
      session.dirty = true;
      return error(`unknown command '${args[0]}'`);
    }
    session.queue.push(args);
    return simple("QUEUED");
  }

  const reply = execute(args, store);
  log(args, reply, store);
  return reply;
}
