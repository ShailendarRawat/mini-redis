import { describe, it, expect } from "vitest";
import { Store } from "../src/store/store.js";

describe("Store expiry", () => {
  it("key disappears exactly when it expires", () => {
    let t = 0;
    const s = new Store(() => t);
    s.set("a", "1", 1000);
    t = 999;
    expect(s.get("a")).toBe("1");
    t = 1000;
    expect(s.get("a")).toBeNull();
  });

  it("ttlMs reports -2, -1 and time left", () => {
    let t = 0;
    const s = new Store(() => t);
    expect(s.ttlMs("nope")).toBe(-2);
    s.set("a", "1");
    expect(s.ttlMs("a")).toBe(-1);
    s.set("b", "1", 5000);
    t = 2000;
    expect(s.ttlMs("b")).toBe(3000);
  });

  it("expire on a missing key returns false", () => {
    expect(new Store().expire("nope", 1000)).toBe(false);
  });

  it("persist removes the TTL", () => {
    let t = 0;
    const s = new Store(() => t);
    s.set("a", "1", 1000);
    expect(s.persist("a")).toBe(true);
    t = 5000;
    expect(s.get("a")).toBe("1");
  });

  it("a plain set clears an old TTL", () => {
    const s = new Store(() => 0);
    s.set("a", "1", 1000);
    s.set("a", "2");
    expect(s.ttlMs("a")).toBe(-1);
  });

  it("sweep removes expired keys and counts them", () => {
    let t = 0;
    const s = new Store(() => t);
    s.set("a", "1", 100);
    s.set("b", "1", 100);
    s.set("c", "1");
    t = 200;
    expect(s.sweep()).toBe(2);
    expect(s.has("c")).toBe(true);
  });
});
