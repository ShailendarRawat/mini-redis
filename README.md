# mini-redis

![CI](https://github.com/ShailendarRawat/mini-redis/actions/workflows/ci.yml/badge.svg)

A Redis-compatible in-memory database server written from scratch in TypeScript, with no runtime dependencies. It speaks the real Redis wire protocol (RESP), so existing Redis clients and `redis-cli` can talk to it.

## Features

- **RESP protocol** parser and encoder, including partial reads, pipelined commands and inline commands
- **Data types:** strings, lists, hashes and sets, with `WRONGTYPE` errors like Redis
- **Key expiry:** lazy expiry plus a background sweep (`SET ... EX/PX`, `EXPIRE`, `TTL`, `PERSIST`)
- **Persistence:** append-only file (AOF) with replay on start, absolute expiry times, recovery from a half-written tail, and log compaction (`REWRITEAOF` plus automatic rewrite)
- **Transactions:** `MULTI` / `EXEC` / `DISCARD` with per-connection state
- **Atomic counters:** `INCR`, `DECR`, `INCRBY`, `DECRBY`
- **Utilities:** `KEYS`, `DBSIZE`, `FLUSHALL`, `INFO`, `TYPE`
- Unit-tested with Vitest, type-checked in strict mode, built in CI, and shipped as a Docker image

## Quick start

```bash
npm install
npm run dev          # listens on port 6380
```

Connect with the real client (if you have it):

```bash
redis-cli -p 6380
> SET name Shailendar
OK
> GET name
"Shailendar"
```

Or with the bundled scripts (no Redis install needed):

```bash
node tests/client.mjs SET name Shailendar
node tests/client.mjs GET name
node tests/send.mjs "MULTI" "SET a 1" "INCR a" "EXEC"   # several commands on one connection
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `MINI_REDIS_PORT` | `6380` | TCP port to listen on |
| `MINI_REDIS_AOF` | `appendonly.aof` | AOF file path, or `off` to disable persistence |
| `MINI_REDIS_AOF_REWRITE_MIN_SIZE` | `67108864` | Never auto-rewrite a log smaller than this many bytes |
| `MINI_REDIS_AOF_REWRITE_PERCENT` | `100` | Auto-rewrite once the log has grown by this percent since the last rewrite |

### Docker

```bash
docker build -t mini-redis .
docker run --rm -p 6380:6380 -v mini-redis-data:/data mini-redis
```

## Architecture

```mermaid
flowchart LR
  C[Client] -->|TCP + RESP| S[TCP server]
  S --> P[RESP parser]
  P --> H[Session handler<br/>MULTI/EXEC queue]
  H --> R[Command table]
  R --> D[(In-memory store)]
  H -->|successful writes| A[AOF writer]
  A --> F[(appendonly.aof)]
  F -. replay on start .-> D
  E[Expiry sweep, every 1s] --> D
```

Request flow for `SET name Shailendar`: the TCP server buffers bytes per connection, the parser extracts complete commands, the session handler runs or queues the command, the command table finds the handler, the store updates, the AOF writer appends the command to disk, and only then is `+OK` sent back.

```
src/
  server.ts          TCP server, one session per connection
  session.ts         MULTI / EXEC / DISCARD and command dispatch
  aof.ts             append-only file: log, replay, torn-tail recovery
  resp/              protocol parser and encoder
  commands/          command table, one handler per command
  store/             in-memory data store with types, expiry and counters
tests/               Vitest unit tests (fake clock for expiry, temp files for AOF)
benchmarks/          load-testing tool
```

## Design decisions

- **Single-threaded command execution.** Like Redis, commands run one at a time, so every command is atomic and `INCR` needs no locks. `EXEC` runs its whole queue in one uninterrupted stretch.
- **TCP is a byte stream.** Each connection keeps a buffer, and the parser returns "need more data" for incomplete commands instead of failing. Several pipelined commands in one chunk are all handled.
- **Lazy plus active expiry.** Expired keys are removed when accessed, and a once-per-second sweep removes the ones nobody touches. The store takes an injectable clock, so expiry tests run instantly with no sleeping.
- **AOF stores absolute expiry times.** `SET k v EX 10` is logged as `SET k v` plus `PEXPIREAT k <timestamp>`, so replaying the log later does not give the key a fresh 10 seconds.
- **Write-ahead logging.** Writes go to the file before the reply is sent, and the file is `fsync`ed once per second, the same trade-off as Redis `appendfsync everysec`. A crash of the process loses nothing, and a power cut can lose up to about one second.
- **Crash recovery.** If the server dies in the middle of a write, the incomplete command at the end of the file is detected and truncated on the next start.
- **AOF rewrite (compaction).** The log is replaced by a minimal snapshot of the current data (`SET`, `RPUSH`, `HSET`, `SADD` plus absolute `PEXPIREAT`), written to a temp file, `fsync`ed, then swapped in with an atomic `rename`, so a crash leaves either the complete old log or the complete new one. It runs when you send `REWRITEAOF`, or automatically once the log passes a minimum size and has grown by a set percentage. Because commands run on a single thread, nothing can slip in between the snapshot and the swap.
- **Empty collections are deleted automatically,** matching Redis behavior.

## Benchmarks

Run against a throwaway server so your real data is never touched. The tool refuses to run against a server that holds non-benchmark keys.

```bash
npm run build
MINI_REDIS_PORT=6381 MINI_REDIS_AOF=off node dist/server.js     # terminal 1
npm run bench -- --port 6381                                     # terminal 2
npm run bench -- --port 6381 --pipeline 16
```

Results (fill in from your own run):

| Setup | SET ops/sec | GET ops/sec | INCR ops/sec |
|---|---|---|---|
| AOF off, 50 clients, no pipelining | 127,560 | 138,840 | 142,911 |
| AOF off, 50 clients, pipeline 16 | 353,059 | 400,801 | 420,252 |
| AOF on (fsync every second), 50 clients | 76,871 | 135,278 | 81,828 |

Machine: Apple M2 (8 cores), Node v25.9.0, Darwin arm64. The benchmark tool runs on the same machine as the server and shares its CPU, so the numbers are indicative, not absolute.

## Testing

```bash
npm test             # unit tests
npx tsc --noEmit     # strict type check
```

## Known limitations

- Integers are JavaScript numbers, so counters stop at 2^53 - 1 instead of Redis's 64-bit range.
- `LPUSH` uses `Array.unshift`, which is O(n). A deque or linked list would make it O(1).
- The AOF rewrite is synchronous: the server is paused while the snapshot is written, so a very large dataset causes a noticeable pause. Redis avoids this by forking a child process and buffering new writes meanwhile.
- `WATCH` (optimistic locking) is not implemented.
- `EXEC` writes its commands to the AOF one by one, so a crash in the middle could leave part of a transaction in the log. Redis wraps them in `MULTI`/`EXEC`.
- Wrong-arity commands inside `MULTI` are reported at `EXEC` time, not at queue time.
- `KEYS` is O(n) and blocks the server. There is no `SCAN`.
- No authentication, TLS, replication, pub/sub or clustering.
