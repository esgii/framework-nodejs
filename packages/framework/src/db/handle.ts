import { QueryError } from "./conditions.ts";
import type { Database } from "./connection.ts";

/**
 * Ce que l'app reçoit dans ctx.db : une poignée opaque sur la base, sans aucune méthode.
 *
 * § 2.7 : « l'API ne permet pas de construire une requête brute à partir d'une chaîne ».
 * Donner la vraie connexion (Database) à l'app lui ouvrirait `db.query("DELETE ...")`.
 * La poignée, elle, ne sert qu'à être passée au Query Builder (`q.all(db, ...)`, `insert(...).run(db)`),
 * à `transaction(db, ...)` et à `ping(db)`, qui retrouvent la connexion en interne.
 */
export class DbHandle {
    // Champ privé : sans lui, n'importe quel objet `{}` aurait le même type qu'une poignée.
    readonly #brand = "DbHandle";
}

/** Poignée → connexion. Seul ce module peut la lire : l'app n'a aucun moyen d'atteindre la connexion. */
const connections = new WeakMap<DbHandle, Database>();

/** Ce que le Query Builder accepte : une poignée (l'app) ou la connexion elle-même (le framework, les tests). */
export type Connection = DbHandle | Database;

/** Enveloppe une connexion dans une poignée (fait par le kernel, une fois au démarrage). */
export function toHandle(database: Database): DbHandle {
    const handle = new DbHandle();
    connections.set(handle, database);
    return handle;
}

/** Retrouve la connexion derrière une poignée ; une connexion passée directement est rendue telle quelle. */
export function connectionOf(db: Connection): Database {
    if (!(db instanceof DbHandle)) return db;
    const database = connections.get(db);
    if (database === undefined) throw new QueryError("Unknown database handle: use ctx.db");
    return database;
}

/** Vérifie que la base répond (SELECT 1) ; échoue si elle est injoignable. Sert à la route d'état. */
export async function ping(db: DbHandle): Promise<void> {
    return connectionOf(db).ping();
}

/**
 * Exécute `fn` dans une transaction : COMMIT si elle réussit, ROLLBACK si elle lève (QB-08).
 * Les requêtes de `fn` doivent utiliser `trx`, pas `db` : `db` passerait par une autre connexion.
 */
export async function transaction<T>(db: DbHandle, fn: (trx: DbHandle) => Promise<T>): Promise<T> {
    // async : une poignée inconnue donne une promesse rejetée, pas une exception immédiate.
    return connectionOf(db).transaction((trx) => fn(toHandle(trx)));
}
