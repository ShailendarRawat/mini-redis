import { describe, it, expect } from "vitest";
import { Store } from "../src/store/store.js";
import { execute } from "../src/commands/index.js";

const run = (s: Store, ...args: string[]) => execute(args, s);

describe("commands", () => {
  it("SET then GET", () => {
    const s = new Store();
    expect(run(s, "SET", "a", "1")).toBe("+OK\r\n");
    expect(run(s, "GET", "a")).toBe("$1\r\n1\r\n");
  });

  it("GET on a missing key returns null bulk", () => {
    expect(run(new Store(), "GET", "nope")).toBe("$-1\r\n");
  });

  it("DEL returns the number of deleted keys", () => {
    const s = new Store();
    run(s, "SET", "a", "1");
    run(s, "SET", "b", "2");
    expect(run(s, "DEL", "a", "b", "c")).toBe(":2\r\n");
    expect(run(s, "GET", "a")).toBe("$-1\r\n");
  });

  it("EXISTS counts existing keys", () => {
    const s = new Store();
    run(s, "SET", "a", "1");
    expect(run(s, "EXISTS", "a", "a", "z")).toBe(":2\r\n");
  });

  it("is case-insensitive for command names", () => {
    expect(run(new Store(), "ping")).toBe("+PONG\r\n");
  });

  it("rejects wrong argument counts", () => {
    expect(run(new Store(), "SET", "a")).toMatch(/^-ERR wrong number/);
  });

  it("rejects unknown commands", () => {
    expect(run(new Store(), "NOPE")).toMatch(/^-ERR unknown command/);
  });
});
