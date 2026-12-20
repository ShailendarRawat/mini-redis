import { describe, it, expect } from "vitest";
import { Store } from "../src/store/store.js";
import { createSession, handle } from "../src/session.js";

function setup() {
  const store = new Store();
  const logged: string[][] = [];
  const log = (args: string[]) => {
    logged.push(args);
  };
  const run = (session: ReturnType<typeof createSession>, ...args: string[]) =>
    handle(args, store, session, log);
  return { store, logged, run };
}

describe("transactions", () => {
  it("queues commands and returns all results at EXEC, in order", () => {
    const { run } = setup();
    const c = createSession();
    expect(run(c, "MULTI")).toBe("+OK\r\n");
    expect(run(c, "SET", "a", "1")).toBe("+QUEUED\r\n");
    expect(run(c, "GET", "a")).toBe("+QUEUED\r\n");
    expect(run(c, "EXEC")).toBe("*2\r\n+OK\r\n$1\r\n1\r\n");
  });

  it("does not apply anything before EXEC", () => {
    const { run } = setup();
    const c1 = createSession();
    const c2 = createSession();
    run(c1, "MULTI");
    run(c1, "SET", "a", "1");
    expect(run(c2, "GET", "a")).toBe("$-1\r\n");
    run(c1, "EXEC");
    expect(run(c2, "GET", "a")).toBe("$1\r\n1\r\n");
  });

  it("DISCARD drops the queue", () => {
    const { run } = setup();
    const c = createSession();
    run(c, "MULTI");
    run(c, "SET", "z", "9");
    expect(run(c, "DISCARD")).toBe("+OK\r\n");
    expect(run(c, "GET", "z")).toBe("$-1\r\n");
  });

  it("EXEC without MULTI is an error", () => {
    const { run } = setup();
    expect(run(createSession(), "EXEC")).toBe("-ERR EXEC without MULTI\r\n");
  });

  it("DISCARD without MULTI is an error", () => {
    const { run } = setup();
    expect(run(createSession(), "DISCARD")).toBe("-ERR DISCARD without MULTI\r\n");
  });

  it("nested MULTI is an error but keeps the transaction alive", () => {
    const { run } = setup();
    const c = createSession();
    run(c, "MULTI");
    run(c, "SET", "a", "1");
    expect(run(c, "MULTI")).toBe("-ERR MULTI calls can not be nested\r\n");
    expect(run(c, "EXEC")).toBe("*1\r\n+OK\r\n");
  });

  it("an unknown command aborts the whole transaction", () => {
    const { run } = setup();
    const c = createSession();
    run(c, "MULTI");
    run(c, "SET", "a", "1");
    expect(run(c, "FOO")).toMatch(/^-ERR unknown command/);
    expect(run(c, "EXEC")).toBe(
      "-EXECABORT Transaction discarded because of previous errors.\r\n"
    );
    expect(run(c, "GET", "a")).toBe("$-1\r\n"); // nothing ran, and the session is back to normal
  });

  it("a runtime error does not stop the other commands", () => {
    const { run } = setup();
    const c = createSession();
    run(c, "SET", "s", "x");
    run(c, "MULTI");
    run(c, "LPUSH", "s", "a");
    run(c, "GET", "s");
    expect(run(c, "EXEC")).toBe(
      "*2\r\n-WRONGTYPE Operation against a key holding the wrong kind of value\r\n$1\r\nx\r\n"
    );
  });

  it("logs to the AOF only when commands run at EXEC", () => {
    const { run, logged } = setup();
    const c = createSession();
    run(c, "MULTI");
    run(c, "SET", "a", "1");
    expect(logged).toHaveLength(0);
    run(c, "EXEC");
    expect(logged).toEqual([["SET", "a", "1"]]);
  });

  it("the session can be reused after EXEC", () => {
    const { run } = setup();
    const c = createSession();
    run(c, "MULTI");
    run(c, "EXEC");
    expect(run(c, "SET", "a", "1")).toBe("+OK\r\n");
  });
});
