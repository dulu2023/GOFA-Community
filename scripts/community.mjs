import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
if (existsSync(new URL(".env",root))) process.loadEnvFile(fileURLToPath(new URL(".env", root)));
const env = {
  ...process.env,
  AUTH_MODE: "playtest", ECONOMY_RULE_VERSION:"slice-economy-3",
  PLANET_BASE_RULE_VERSION: "slice-planet-base-5", STRUCTURE_FUNCTION_RULE_VERSION:"slice-structure-function-5",
  HOST: "127.0.0.1", WORKER_HEALTH_HOST: "127.0.0.1",
  PORT: process.env.PORT || "3000", WORKER_HEALTH_PORT:process.env.WORKER_HEALTH_PORT || "3001",
  VOID_NPC_ENABLED:"true", VOID_AI_ENABLED:process.env.VOID_AI_ENABLED || "false",
  AUTONOMOUS_PLAYER_ENABLED:process.env.AUTONOMOUS_PLAYER_ENABLED || "false"
};
env.PUBLIC_ORIGIN ||= "http://127.0.0.1:"+env.PORT;
env.WORKER_HEALTH_URL = "http://127.0.0.1:"+env.WORKER_HEALTH_PORT;
if (!env.DATABASE_URL || env.DATABASE_URL.includes('REPLACE_PASSWORD') || (env.SESSION_SECRET?.length || 0)<32) throw new Error("Set DATABASE_URL and a unique SESSION_SECRET in .env");
const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
function run(dir, entry, once=false) {
  const child=spawn(process.execPath,["--import","tsx",entry],{
    cwd:fileURLToPath(new URL(dir+"/",root)),stdio:"inherit",env
  });
  children.add(child);
  child.on("error", error=>{ console.error(error.message);stop(1); });
  child.on("exit", code=>{
    children.delete(child);
    if (!stopping) stop(once && code===0 ? 0 : 1);
  });
}
process.once("SIGINT",()=>stop(0));
process.once("SIGTERM",()=>stop(0));
if (process.argv[2]==="init") {
  run("packages/persistence","src/community-init.ts",true);
} else {
  if (!existsSync(new URL("apps/web/dist/index.html",root))) throw new Error("Run pnpm build first");
  console.log("Community URL:",env.PUBLIC_ORIGIN);
  run("apps/worker","src/main.ts");
  run("apps/server","src/main.ts");
}
