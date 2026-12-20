type Entry = { value: string; expiresAt: number | null };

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

  get(key: string): string | null {
    return this.live(key)?.value ?? null;
  }

  // A plain SET replaces the old value and clears any old TTL.
  set(key: string, value: string, ttlMs?: number): void {
    this.data.set(key, {
      value,
      expiresAt: ttlMs === undefined ? null : this.now() + ttlMs,
    });
  }

  del(key: string): boolean {
    if (!this.live(key)) return false;
    return this.data.delete(key);
  }

  has(key: string): boolean {
    return this.live(key) !== undefined;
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
}
