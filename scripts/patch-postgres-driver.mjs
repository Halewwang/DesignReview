import fs from "node:fs";
import path from "node:path";

const connectionPath = path.resolve(process.cwd(), "node_modules/postgres/src/connection.js");
const vulnerable = "const x = socket.write(chunk, fn)";
const guarded = "const x = socket ? socket.write(chunk, fn) : false";

if (!fs.existsSync(connectionPath)) {
  throw new Error(`postgres driver source not found: ${connectionPath}`);
}

const source = fs.readFileSync(connectionPath, "utf8");
if (source.includes(guarded)) process.exit(0);
if (!source.includes(vulnerable)) {
  throw new Error("postgres driver layout changed; review the queued-write socket guard before installing");
}

fs.writeFileSync(connectionPath, source.replace(vulnerable, guarded));
