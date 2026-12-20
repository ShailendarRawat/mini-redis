export type ParseResult = { args: string[]; consumed: number };

function readLine(buf: Buffer, pos: number): { line: string; next: number } | null {
  const idx = buf.indexOf("\r\n", pos);
  if (idx === -1) return null;
  return { line: buf.toString("utf8", pos, idx), next: idx + 2 };
}

function parseInline(buf: Buffer): ParseResult | null {
  const idx = buf.indexOf("\n");
  if (idx === -1) return null;
  const line = buf.toString("utf8", 0, idx).replace(/\r$/, "");
  const args = line.split(/\s+/).filter(Boolean);
  return { args, consumed: idx + 1 };
}

// Returns null when the buffer doesn't hold a complete command yet.
export function parseCommand(buf: Buffer): ParseResult | null {
  if (buf.length === 0) return null;
  if (buf[0] !== 0x2a) return parseInline(buf); // not '*', so plain text like "PING"

  const head = readLine(buf, 0);
  if (!head) return null;
  const count = Number(head.line.slice(1));
  if (!Number.isInteger(count) || count < 0) {
    throw new Error("Protocol error: invalid multibulk length");
  }

  let pos = head.next;
  const args: string[] = [];
  for (let i = 0; i < count; i++) {
    const lenLine = readLine(buf, pos);
    if (!lenLine) return null;
    if (lenLine.line[0] !== "$") throw new Error("Protocol error: expected '$'");
    const len = Number(lenLine.line.slice(1));
    if (!Number.isInteger(len) || len < 0) throw new Error("Protocol error: invalid bulk length");

    const start = lenLine.next;
    const end = start + len;
    if (buf.length < end + 2) return null; // data hasn't fully arrived
    args.push(buf.toString("utf8", start, end));
    pos = end + 2;
  }
  return { args, consumed: pos };
}