import pg from "pg";
import { QueryError } from "./conditions.ts";

export interface QueryResult {
  readonly rows: Record<string, unknown>[];
  readonly rowCount: number;
}

export interface Database {
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
  ping(): Promise<void>;
  close(): Promise<void>;
  transaction<T>(fn: (trx: Database) => Promise<T>): Promise<T>;
}

export type DatabaseErrorHandler = (error: Error) => void;

/**
 * Crée le pool de connexions PostgreSQL : requêtes, ping, fermeture et transactions.
 * Utilisée par : createKernel (core/kernel.ts).
 */
export function createDatabase(
  url: string,
  onError: DatabaseErrorHandler,
): Database {
  const pool = new pg.Pool({ connectionString: url });
  pool.on("error", onError);

  let closing: Promise<void> | undefined;

  return {
    async query(sql, params = []) {
      return toResult(await pool.query(sql, params));
    },

    async ping() {
      await pool.query("SELECT 1");
    },

    close() {
      closing ??= pool.end();
      return closing;
    },

    async transaction<T>(fn: (trx: Database) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      client.on("error", onError);
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn(onClient(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch((rollbackError: Error) => {
          broken = rollbackError;
        });
        throw error;
      } finally {
        if (broken === undefined) client.off("error", onError);
        client.release(broken);
      }
    },
  };
}

export const noDatabase: Database = {
  query: missing,
  ping: missing,
  close: missing,
  transaction: missing,
};

/**
 * Lève une erreur claire quand on utilise la base d'un contexte construit hors du kernel.
 * Utilisée par : noDatabase (db/connection.ts).
 */
async function missing(): Promise<never> {
  throw new QueryError("No database: ctx.db is provided by the kernel");
}

/**
 * Donne la base vue depuis une transaction : toutes les requêtes passent par la même connexion.
 * Utilisée par : transaction de createDatabase (db/connection.ts).
 */
function onClient(client: pg.PoolClient): Database {
  return {
    async query(sql, params = []) {
      return toResult(await client.query(sql, params));
    },

    async ping() {
      await client.query("SELECT 1");
    },

    async close() {
      throw new QueryError(
        "Cannot close the database from inside a transaction",
      );
    },

    async transaction() {
      throw new QueryError(
        "Nested transactions are not supported: use trx directly",
      );
    },
  };
}

/**
 * Convertit un résultat du pilote pg en QueryResult (lignes et nombre de lignes).
 * Utilisée par : query de createDatabase et de onClient (db/connection.ts).
 */
function toResult(result: pg.QueryResult): QueryResult {
  return { rows: result.rows, rowCount: result.rowCount ?? 0 };
}

/**
 * Vrai si PostgreSQL a refusé l'écriture à cause d'une contrainte UNIQUE (code 23505).
 * Utilisée par : register (apps/api/src/controllers/auth.ts).
 */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "23505";
}
