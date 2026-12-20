import net from "node:net";

// Usage: node tests/send.mjs "MULTI" "SET a 1" "EXEC"
// Sends every argument as one line over a single connection and prints the replies.
const lines = process.argv.slice(2);
const socket = net.connect(6380, "localhost", () => {
  socket.write(lines.map((l) => l + "\r\n").join(""));
});
socket.on("data", (d) => process.stdout.write(d.toString()));
socket.on("error", (e) => console.error("error:", e.message));
setTimeout(() => socket.end(), 500);
