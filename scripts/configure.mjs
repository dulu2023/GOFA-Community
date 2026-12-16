import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const config = [
  "DATABASE_URL=postgresql://gofa_community:REPLACE_PASSWORD@127.0.0.1:5432/gofa_community",
  "SESSION_SECRET=" + randomBytes(32).toString("hex"),
  "NODE_ENV=development",
  "PORT=3000",
  "WORKER_HEALTH_PORT=3001",
  ""
].join("\n");

try {
  writeFileSync(new URL("../.env", import.meta.url), config, {flag: "wx", mode: 0o600});
  console.log("Created .env with a private session key. Set DATABASE_URL before running pnpm db:init.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.error("Keeping existing .env. Edit DATABASE_URL directly.");
  process.exitCode = 1;
}
