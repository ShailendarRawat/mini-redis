import { describe, it, expect } from "vitest";
import { parseCommand } from "../src/resp/parser.js";

const b = (s: string) => Buffer.from(s);

describe("parseCommand", () => {
  it("parses a full command", () => {
    const r = parseCommand(b("*3\r\n$3\r\nSET\r\n$1\r\na\r\n$1\r\n1\r\n"));
    expect(r?.args).toEqual(["SET", "a", "1"]);
  });

  it("returns null for a partial command", () => {
    expect(parseCommand(b("*2\r\n$3\r\nGET\r\n$3\r\nfo"))).toBeNull();
  });

  it("leaves the second pipelined command unconsumed", () => {
    const data = b("*1\r\n$4\r\nPING\r\n*1\r\n$4\r\nPING\r\n");
    const r = parseCommand(data)!;
    expect(r.consumed).toBe(14);
  });

  it("parses inline commands", () => {
    expect(parseCommand(b("PING\r\n"))?.args).toEqual(["PING"]);
  });

  it("throws on a bad protocol", () => {
    expect(() => parseCommand(b("*x\r\n"))).toThrow();
  });
});