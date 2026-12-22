import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const run = promisify(execFile);
const PORT = 6391;

if (!fs.existsSync("dist/server.js")) {
  console.error("dist/server.js not found. Run: npm run build");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mini-redis-bench-"));
const configs = [
  { label: "AOF off, 50 clients, no pipelining", aof: "off", args: [] },
  { label: "AOF off, 50 clients, pipeline 16", aof: "off", args: ["--pipeline", "16"] },
  { label: "AOF on (fsync every second), 50 clients", aof: path.join(tmp, "bench.aof"), args: [] },
];

function startServer(aof) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", ["dist/server.js"], {
      env: { ...process.env, MINI_REDIS_PORT: String(PORT), MINI_REDIS_AOF: aof },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let ready = false;
    child.stdout.on("data", (d) => {
      if (!ready && d.toString().includes("listening on port")) {
        ready = true;
        resolve(child);
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!ready) reject(new Error(`server exited early (code ${code}); is port ${PORT} already in use?`));
    });
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGTERM");
  });
}

const results = [];
let full = "";

try {
  for (const cfg of configs) {
    console.log(`\n== ${cfg.label} ==`);
    const server = await startServer(cfg.aof);
    let out;
    try {
      ({ stdout: out } = await run(
        "node",
        ["benchmarks/bench.mjs", "--port", String(PORT), ...cfg.args],
        { maxBuffer: 10 * 1024 * 1024 }
      ));
    } finally {
      await stopServer(server);
    }
    console.log(out);
    full += `== ${cfg.label} ==\n${out}\n`;

    const ops = {};
    for (const line of out.split("\n")) {
      const m = line.match(/^(SET|GET|INCR|RPUSH)\s+([\d,]+)/);
      if (m) ops[m[1]] = Number(m[2].replace(/,/g, ""));
    }
    for (const k of ["SET", "GET", "INCR"]) {
      if (ops[k] === undefined) throw new Error(`could not read ${k} result for: ${cfg.label}`);
    }
    results.push({ ...cfg, ops });
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const cpu = os.cpus()[0]?.model ?? "unknown CPU";
const machine = `${cpu} (${os.cpus().length} cores), Node ${process.version}, ${os.type()} ${os.arch()}`;
fs.writeFileSync(
  "benchmarks/results.txt",
  `Run on ${new Date().toISOString()}\nMachine: ${machine}\n\n${full}`
);

const fmt = (n) => n.toLocaleString("en-US");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
let readme = fs.readFileSync("README.md", "utf8");

for (const r of results) {
  const row = `| ${r.label} | ${fmt(r.ops.SET)} | ${fmt(r.ops.GET)} | ${fmt(r.ops.INCR)} |`;
  const re = new RegExp("^\\| " + escapeRe(r.label) + " \\|.*$", "m");
  if (re.test(readme)) readme = readme.replace(re, () => row);
  else console.warn(`README row not found for: ${r.label}`);
}
readme = readme.replace(/^Machine: _your Mac model and Node version_\./m, () => `Machine: ${machine}.`);
fs.writeFileSync("README.md", readme);

console.log("Done. Full output saved to benchmarks/results.txt and the README table is updated.");
