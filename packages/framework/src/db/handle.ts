import { QueryError } from "./conditions.ts";
import type { Database } from "./connection.ts";

/**
 * Poignée opaque sur la base, donnée à l'app dans ctx.db à la place de la vraie connexion.
 * Utilisée par : toHandle (db/handle.ts).
 */
export class DbHandle {
    readonly #brand = "DbHandle";
}

const connections = new WeakMap<DbHandle, Database>();

export type Connection = DbHandle | Database;

/**
 * Enveloppe une connexion dans une poignée opaque.
 * Utilisée par : createKernel (core/kernel.ts), transaction (db/handle.ts), http/context.ts.
 */
export function toHandle(database: Database): DbHandle {
    const handle = new DbHandle();
    connections.set(handle, database);
    return handle;
}

/**
 * Retrouve la connexion cachée derrière une poignée.
 * Utilisée par : ping, transaction (db/handle.ts), SelectQuery.all, SelectQuery.paginate (db/select.ts), InsertQuery.run, FilteredQuery.run (db/write.ts).
 */
export function connectionOf(db: Connection): Database {
    if (!(db instanceof DbHandle)) return db;
    const database = connections.get(db);
    if (database === undefined) throw new QueryError("Unknown database handle: use ctx.db");
    return database;
}

/**
 * Vérifie que la base répond (SELECT 1).
 * Utilisée par : status (apps/api/src/controllers/status.ts).
 */
export async function ping(db: DbHandle): Promise<void> {
    return connectionOf(db).ping();
}

/**
 * Exécute une fonction dans une transaction : COMMIT si elle réussit, ROLLBACK si elle lève.
 * Utilisée par : createStep, moveStep (apps/api/src/controllers/steps.ts).
 */
export async function transaction<T>(db: DbHandle, fn: (trx: DbHandle) => Promise<T>): Promise<T> {
    return connectionOf(db).transaction((trx) => fn(toHandle(trx)));
}
