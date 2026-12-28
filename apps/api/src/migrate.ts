import { migrate, pgDb } from "./db.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const db = pgDb(url);
const applied = await migrate(db);
console.log(applied.length ? `applied: ${applied.join(", ")}` : "nothing to apply");
await db.close();
