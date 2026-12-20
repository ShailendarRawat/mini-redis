export const simple = (s: string) => `+${s}\r\n`;
export const error = (s: string) => `-ERR ${s}\r\n`;
export const integer = (n: number) => `:${n}\r\n`;
export const bulk = (s: string | null) =>
  s === null ? "$-1\r\n" : `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
export const wrongType = () =>
  "-WRONGTYPE Operation against a key holding the wrong kind of value\r\n";
export const array = (items: (string | null)[]) =>
  `*${items.length}\r\n` + items.map((i) => bulk(i)).join("");

// Encodes a command the way a client would send it (used for the AOF file).
export const command = (args: string[]) =>
  `*${args.length}\r\n` + args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("");
