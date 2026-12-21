import net from "node:net";

// Usage: npm run bench -- [--clients 50] [--requests 100000] [--pipeline 1] [--size 16] [--port 6380] [--force]
// Run it against a THROWAWAY server (see README). It writes keys that start with "bench:".

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? def : Number(process.argv[i + 1]);
};
const CLIENTS = arg("clients", 50);
const REQUESTS = arg("requests", 100000);
const PIPELINE = arg("pipeline", 1);
const VALUE = "x".repeat(arg("size", 16));
const PORT = arg("port", 6380);
const FORCE = process.argv.includes("--force");
const HOST = "127.0.0.1";

const encode = (args) =>
  `*${args.length}\r\n` + args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("");

// Sends one command on its own connection and returns only the first reply line.
function firstLine(args) {
  return new Promise((resolve, reject) => {
    const s = net.connect(PORT, HOST, () => s.write(encode(args)));
    let buf = "";
    s.on("data", (d) => {
      buf += d.toString("latin1");
      const i = buf.indexOf("\r\n");
      if (i !== -1) {
        s.destroy();
        resolve(buf.slice(0, i));
      }
    });
    s.on("error", reject);
  });
}

// Removes every complete reply from state.buf and returns how many there were.
function consume(state) {
  let n = 0;
  for (;;) {
    const b = state.buf;
    if (b.length === 0) break;
    const eol = b.indexOf("\r\n");
    if (eol === -1) break;
    const t = b[0];
    let end;
    if (t === "$") {
      const len = parseInt(b.slice(1, eol), 10);
      end = len < 0 ? eol + 2 : eol + 2 + len + 2;
      if (b.length < end) break;
    } else if (t === "+" || t === "-" || t === ":") {
      end = eol + 2;
    } else {
      throw new Error("unexpected reply: " + JSON.stringify(b.slice(0, 30)));
    }
    state.buf = b.slice(end);
    n++;
  }
  return n;
}

function runClient(makeArgs, base, count, latencies) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(PORT, HOST);
    socket.setNoDelay(true);
    const state = { buf: "" };
    let sent = 0;
    let outstanding = 0;
    let started = 0n;

    const sendBatch = () => {
      const size = Math.min(PIPELINE, count - sent);
      let payload = "";
      for (let i = 0; i < size; i++) payload += encode(makeArgs(base + sent + i));
      sent += size;
      outstanding = size;
      started = process.hrtime.bigint();
      socket.write(payload);
    };

    socket.on("connect", sendBatch);
    socket.on("data", (d) => {
      state.buf += d.toString("latin1");
      outstanding -= consume(state);
      if (outstanding === 0) {
        latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
        if (sent >= count) {
          socket.end();
          resolve();
        } else {
          sendBatch();
        }
      }
    });
    socket.on("error", reject);
  });
}

async function runWorkload(name, makeArgs) {
  const perClient = Math.ceil(REQUESTS / CLIENTS);
  const total = perClient * CLIENTS;
  const latencies = [];
  const t0 = process.hrtime.bigint();
  await Promise.all(
    Array.from({ length: CLIENTS }, (_, c) => runClient(makeArgs, c * perClient, perClient, latencies))
  );
  const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
  latencies.sort((a, b) => a - b);
  const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))];
  return { name, ops: total / seconds, p50: pct(0.5), p99: pct(0.99), max: latencies[latencies.length - 1] };
}

async function main() {
  // Safety: refuse to run if the server holds keys that are not ours.
  let total, ours;
  try {
    total = Number((await firstLine(["DBSIZE"])).slice(1));
    ours = Number((await firstLine(["KEYS", "bench:*"])).slice(1));
  } catch (e) {
    console.error(`Cannot connect to ${HOST}:${PORT} (${e.message}). Is the server running?`);
    process.exit(1);
  }
  if (total !== ours && !FORCE) {
    console.error(
      `The server on port ${PORT} holds ${total - ours} key(s) that do not start with "bench:".\n` +
        `Start a throwaway server instead (see the README), or pass --force if you are sure.`
    );
    process.exit(1);
  }

  console.log(
    `${CLIENTS} clients, ${REQUESTS} requests per test, pipeline ${PIPELINE}, value ${VALUE.length} bytes, port ${PORT}\n`
  );

  const workloads = [
    ["SET", (i) => ["SET", `bench:key:${i % 10000}`, VALUE]],
    ["GET", (i) => ["GET", `bench:key:${i % 10000}`]],
    ["INCR", () => ["INCR", "bench:counter"]],
    ["RPUSH", (i) => ["RPUSH", `bench:list:${i % 100}`, VALUE]],
  ];

  const rows = [];
  for (const [name, make] of workloads) rows.push(await runWorkload(name, make));

  const note = PIPELINE > 1 ? "per batch" : "per request";
  console.log(
    "command".padEnd(8) + "ops/sec".padStart(12) + `p50 ms (${note})`.padStart(24) + "p99 ms".padStart(10) + "max ms".padStart(10)
  );
  for (const r of rows) {
    console.log(
      r.name.padEnd(8) +
        Math.round(r.ops).toLocaleString("en-US").padStart(12) +
        r.p50.toFixed(2).padStart(24) +
        r.p99.toFixed(2).padStart(10) +
        r.max.toFixed(2).padStart(10)
    );
  }
}

main();
