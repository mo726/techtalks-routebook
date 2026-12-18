import "server-only";
import { Pool } from "pg";

const globalForPool = globalThis as typeof globalThis & {
  routeBookPool?: Pool;
};

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL is required for staff profile access.");
  }

  const isProduction = process.env.NODE_ENV === "production";
  const ca = process.env.DATABASE_SSL_CA?.trim();
  if (isProduction && !ca) {
    throw new Error("DATABASE_SSL_CA is required for verified PostgreSQL TLS in production.");
  }

  return new Pool({
    connectionString,
    max: 1,
    ssl: isProduction ? { rejectUnauthorized: true, ca } : undefined,
  });
}

export function getPool(): Pool {
  const existingPool = globalForPool.routeBookPool;
  if (existingPool) {
    return existingPool;
  }

  const newPool = createPool();
  globalForPool.routeBookPool = newPool;
  return newPool;
}
