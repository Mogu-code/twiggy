import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { getDatabaseUrl } from "./env.js";
import * as schema from "./schema.js";

const { Pool } = pg;

export type Database = NodePgDatabase<typeof schema>;

let poolInstance: pg.Pool | null = null;
let dbInstance: Database | null = null;

export function getPool(options?: { unpooled?: boolean }): pg.Pool {
  if (!poolInstance) {
    poolInstance = new Pool({
      connectionString: getDatabaseUrl(options),
      max: 10,
    });
  }
  return poolInstance;
}

export function getDb(options?: { unpooled?: boolean }): Database {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(options), { schema });
  }
  return dbInstance;
}

export async function closeDb(): Promise<void> {
  if (poolInstance) {
    const p = poolInstance;
    poolInstance = null;
    dbInstance = null;
    await p.end();
  }
}
