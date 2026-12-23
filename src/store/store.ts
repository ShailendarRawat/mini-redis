export class WrongTypeError extends Error {
  constructor() {
    super("WRONGTYPE Operation against a key holding the wrong kind of value");
  }
}

export class NotIntegerError extends Error {
  constructor(message = "value is not an integer or out of range") {
    super(message);
  }
}

// Strict integer parsing: "12" and "-3" are fine; "1.5", "abc", " 7" and "" are not.
export function parseInteger(s: string): number | null {
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

// Converts a glob pattern (* and ?) to a regex. Every other character is literal.
function globToRegex(pattern: string): RegExp {
  let re = "";
  for (const ch of pattern) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$", "s");
}

type DataMap = {
  string: string;
  list: string[];
  hash: Map<string, string>;
  set: Set<string>;
};
type Kind = keyof DataMap;
type Entry = { kind: Kind; data: DataMap[Kind]; expiresAt: number | null };

export class Store {
  private data = new Map<string, Entry>();

  constructor(private now: () => number = Date.now) {}

  // Returns the entry only if it exists and has not expired (lazy expiry).
  private live(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (!e) return undefined;
    if (e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  // Returns the data if the key exists with the right kind, undefined if missing,
  // and throws WrongTypeError if the key holds a different kind.
  private read<K extends Kind>(key: string, kind: K): DataMap[K] | undefined {
    const e = this.live(key);
    if (!e) return undefined;
    if (e.kind !== kind) throw new WrongTypeError();
    return e.data as DataMap[K];
  }

  private getOrCreate<K extends Kind>(key: string, kind: K, make: () => DataMap[K]): DataMap[K] {
    const existing = this.read(key, kind);
    if (existing !== undefined) return existing;
    const data = make();
    this.data.set(key, { kind, data, expiresAt: null });
    return data;
  }

  // Redis deletes a collection as soon as it becomes empty.
  private dropIfEmpty(key: string, size: number): void {
    if (size === 0) this.data.delete(key);
  }

  // ---------- strings ----------
  get(key: string): string | null {
    return this.read(key, "string") ?? null;
  }

  // SET replaces whatever was there (any kind) and clears any old TTL.
  set(key: string, value: string, ttlMs?: number): void {
    this.data.set(key, {
      kind: "string",
      data: value,
      expiresAt: ttlMs === undefined ? null : this.now() + ttlMs,
    });
  }

  // ---------- generic ----------
  del(key: string): boolean {
    if (!this.live(key)) return false;
    return this.data.delete(key);
  }

  has(key: string): boolean {
    return this.live(key) !== undefined;
  }

  type(key: string): string {
    return this.live(key)?.kind ?? "none";
  }

  expire(key: string, ttlMs: number): boolean {
    const e = this.live(key);
    if (!e) return false;
    e.expiresAt = this.now() + ttlMs;
    return true;
  }

  persist(key: string): boolean {
    const e = this.live(key);
    if (!e || e.expiresAt === null) return false;
    e.expiresAt = null;
    return true;
  }

  // Absolute expiry time (ms since epoch). Used by PEXPIREAT and AOF replay.
  expireAt(key: string, at: number): boolean {
    const e = this.live(key);
    if (!e) return false;
    e.expiresAt = at;
    return true;
  }

  // Absolute expiry time in ms, or null if the key is missing or has no TTL.
  expiresAtMs(key: string): number | null {
    return this.live(key)?.expiresAt ?? null;
  }

  // -2 = key missing, -1 = no expiry, otherwise milliseconds left.
  ttlMs(key: string): number {
    const e = this.live(key);
    if (!e) return -2;
    if (e.expiresAt === null) return -1;
    return e.expiresAt - this.now();
  }

  // Background cleanup: removes every expired key, returns how many.
  sweep(): number {
    let removed = 0;
    const t = this.now();
    for (const [key, e] of this.data) {
      if (e.expiresAt !== null && e.expiresAt <= t) {
        this.data.delete(key);
        removed++;
      }
    }
    return removed;
  }

  // ---------- counters ----------
  // Adds delta to the integer stored in a string key (a missing key counts as 0).
  // Keeps the key's TTL, like Redis.
  incrBy(key: string, delta: number): number {
    const e = this.live(key);
    if (e && e.kind !== "string") throw new WrongTypeError();
    let current = 0;
    if (e) {
      const parsed = parseInteger(e.data as string);
      if (parsed === null) throw new NotIntegerError();
      current = parsed;
    }
    const next = current + delta;
    if (!Number.isSafeInteger(next)) {
      throw new NotIntegerError("increment or decrement would overflow");
    }
    if (e) e.data = String(next);
    else this.data.set(key, { kind: "string", data: String(next), expiresAt: null });
    return next;
  }

  // ---------- keyspace ----------
  keys(pattern: string): string[] {
    const re = globToRegex(pattern);
    const out: string[] = [];
    for (const key of [...this.data.keys()]) {
      if (this.live(key) && re.test(key)) out.push(key);
    }
    return out;
  }

  dbsize(): number {
    let n = 0;
    for (const key of [...this.data.keys()]) if (this.live(key)) n++;
    return n;
  }

  flushAll(): void {
    this.data.clear();
  }

  // ---------- snapshot ----------
  // Yields the commands that rebuild the current dataset from scratch (used by the AOF rewrite).
  // Expired keys are skipped, and expiry times are written as absolute timestamps.
  *dump(): Generator<string[]> {
    const CHUNK = 500;
    for (const key of [...this.data.keys()]) {
      const e = this.live(key);
      if (!e) continue;
      if (e.kind === "string") {
        yield ["SET", key, e.data as string];
      } else if (e.kind === "list") {
        const list = e.data as string[];
        for (let i = 0; i < list.length; i += CHUNK) yield ["RPUSH", key, ...list.slice(i, i + CHUNK)];
      } else if (e.kind === "hash") {
        const flat = [...(e.data as Map<string, string>)].flat();
        for (let i = 0; i < flat.length; i += CHUNK * 2) yield ["HSET", key, ...flat.slice(i, i + CHUNK * 2)];
      } else {
        const members = [...(e.data as Set<string>)];
        for (let i = 0; i < members.length; i += CHUNK) yield ["SADD", key, ...members.slice(i, i + CHUNK)];
      }
      if (e.expiresAt !== null) yield ["PEXPIREAT", key, String(e.expiresAt)];
    }
  }

  // ---------- lists ----------
  lpush(key: string, values: string[]): number {
    const list = this.getOrCreate(key, "list", () => []);
    for (const v of values) list.unshift(v);
    return list.length;
  }

  rpush(key: string, values: string[]): number {
    const list = this.getOrCreate(key, "list", () => []);
    list.push(...values);
    return list.length;
  }

  lpop(key: string): string | null {
    const list = this.read(key, "list");
    if (!list) return null;
    const v = list.shift() ?? null;
    this.dropIfEmpty(key, list.length);
    return v;
  }

  rpop(key: string): string | null {
    const list = this.read(key, "list");
    if (!list) return null;
    const v = list.pop() ?? null;
    this.dropIfEmpty(key, list.length);
    return v;
  }

  llen(key: string): number {
    return this.read(key, "list")?.length ?? 0;
  }

  // Both ends are inclusive and may be negative (-1 = last element).
  lrange(key: string, start: number, stop: number): string[] {
    const list = this.read(key, "list");
    if (!list) return [];
    const len = list.length;
    if (start < 0) start = len + start;
    if (stop < 0) stop = len + stop;
    start = Math.max(start, 0);
    stop = Math.min(stop, len - 1);
    if (start > stop) return [];
    return list.slice(start, stop + 1);
  }

  // ---------- hashes ----------
  // Returns how many fields were newly created (updates don't count).
  hset(key: string, pairs: [string, string][]): number {
    const hash = this.getOrCreate(key, "hash", () => new Map());
    let added = 0;
    for (const [f, v] of pairs) {
      if (!hash.has(f)) added++;
      hash.set(f, v);
    }
    return added;
  }

  hget(key: string, field: string): string | null {
    return this.read(key, "hash")?.get(field) ?? null;
  }

  hdel(key: string, fields: string[]): number {
    const hash = this.read(key, "hash");
    if (!hash) return 0;
    let removed = 0;
    for (const f of fields) if (hash.delete(f)) removed++;
    this.dropIfEmpty(key, hash.size);
    return removed;
  }

  // Flat list: field1, value1, field2, value2, ...
  hgetall(key: string): string[] {
    const hash = this.read(key, "hash");
    if (!hash) return [];
    const out: string[] = [];
    for (const [f, v] of hash) out.push(f, v);
    return out;
  }

  // ---------- sets ----------
  sadd(key: string, members: string[]): number {
    const set = this.getOrCreate(key, "set", () => new Set());
    let added = 0;
    for (const m of members) {
      if (!set.has(m)) {
        set.add(m);
        added++;
      }
    }
    return added;
  }

  srem(key: string, members: string[]): number {
    const set = this.read(key, "set");
    if (!set) return 0;
    let removed = 0;
    for (const m of members) if (set.delete(m)) removed++;
    this.dropIfEmpty(key, set.size);
    return removed;
  }

  smembers(key: string): string[] {
    const set = this.read(key, "set");
    return set ? [...set] : [];
  }

  sismember(key: string, member: string): boolean {
    return this.read(key, "set")?.has(member) ?? false;
  }
}
