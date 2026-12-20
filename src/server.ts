import net from "node:net";
import { parseCommand } from "./resp/parser.js";
import { error } from "./resp/encoder.js";
import { execute } from "./commands/index.js";
import { Store } from "./store/store.js";

const PORT = 6380;
const store = new Store(); // one store shared by all clients

// Background cleanup of expired keys nobody has touched.
setInterval(() => store.sweep(), 1000).unref();

const server = net.createServer((socket) => {
  let pending: Buffer = Buffer.alloc(0);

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
      socket.write(execute(result.args, store));
    }
  });

  socket.on("error", (err) => console.error("socket error:", err.message));
});

server.listen(PORT, () => console.log(`mini-redis listening on port ${PORT}`));
