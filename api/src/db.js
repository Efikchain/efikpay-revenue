import pg from "pg";
import "dotenv/config";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: true }
    });

    export async function query(sql, params = []) {
      return pool.query(sql, params);
      }