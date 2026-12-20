import net from "node:net";

const args = process.argv.slice(2);
const port = 6380;

let msg = `*${args.length}\r\n`;
for (const a of args) msg += `$${Buffer.byteLength(a)}\r\n${a}\r\n`;

const socket = net.connect(port, "localhost", () => socket.write(msg));
socket.on("data", (d) => {
  process.stdout.write(d.toString());
  socket.end();
});
socket.on("error", (e) => console.error("error:", e.message));
