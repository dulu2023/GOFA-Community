import { createDatabase } from "./db.js";
import { refundMothershipBlueprints } from "./refund-mothership-blueprints.js";

const mode = process.argv[2];
if (mode !== "--dry-run" && mode !== "--apply") throw new Error("Expected --dry-run or --apply");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const db = createDatabase(process.env.DATABASE_URL, { max: 1 });
try {
  console.log(JSON.stringify(await refundMothershipBlueprints(db, new Date(), mode === "--dry-run")));
  if (mode === "--apply") {
    const replay = await refundMothershipBlueprints(db, new Date());
    if (replay.refunded !== 0) throw new Error("Unexpected non-idempotent refund");
    console.log(JSON.stringify({ replayRefunded: replay.refunded }));
  }
} finally { await db.close(); }
