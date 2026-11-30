/**
 * La poignée ctx.db (§ 2.7) : l'app passe la base au Query Builder,
 * mais ne peut pas s'en servir pour envoyer une requête SQL écrite à la main.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QueryError } from "../../src/db/conditions.ts";
import { createDatabase, type Database } from "../../src/db/connection.ts";
import { DbHandle, ping, toHandle, transaction } from "../../src/db/handle.ts";
import { quoteIdent } from "../../src/db/identifiers.ts";
import { from } from "../../src/db/select.ts";
import { v } from "../../src/validation/index.ts";
import { insert } from "../../src/db/write.ts";

const TEST_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://postgres:test@localhost:5432/test";
const TABLE = `handle_${process.pid}`;
let database: Database;

beforeAll(async () => {
  database = createDatabase(TEST_URL, () => {});
  await database.query(`CREATE TABLE ${quoteIdent(TABLE)} (id int PRIMARY KEY)`);
});

afterAll(async () => {
  await database.query(`DROP TABLE IF EXISTS ${quoteIdent(TABLE)}`);
  await database.close();
});

/** Les identifiants présents dans la table, triés. */
async function ids(db: DbHandle): Promise<number[]> {
  const rows = await from(TABLE).orderBy("id").all(db, v.object({ id: v.number() }));
  return rows.map((row) => row.id);
}

describe("DbHandle : la base vue par l'app", () => {
  it("n'expose aucune méthode : ni query, ni close, ni transaction", () => {
    const db = toHandle(database);

    expect(Object.keys(db)).toEqual([]);
    expect("query" in db).toBe(false);
    expect("close" in db).toBe(false);
  });

  it("le Query Builder s'exécute à travers la poignée (lecture et écriture)", async () => {
    const db = toHandle(database);

    await insert(TABLE, { id: 1 }).run(db);

    expect(await ids(db)).toContain(1);
  });

  it("ping(db) joint la vraie base", async () => {
    await expect(ping(toHandle(database))).resolves.toBeUndefined();
  });

  it("transaction(db, fn) valide tout si fn réussit", async () => {
    const db = toHandle(database);

    await transaction(db, async (trx) => {
      expect(trx).toBeInstanceOf(DbHandle);
      await insert(TABLE, { id: 10 }).run(trx);
      await insert(TABLE, { id: 11 }).run(trx);
    });

    expect(await ids(db)).toEqual(expect.arrayContaining([10, 11]));
  });

  it("transaction(db, fn) annule tout si fn lève", async () => {
    const db = toHandle(database);

    const failing = transaction(db, async (trx) => {
      await insert(TABLE, { id: 20 }).run(trx);
      throw new Error("boom");
    });

    await expect(failing).rejects.toThrow("boom");
    expect(await ids(db)).not.toContain(20);
  });

  it("une poignée fabriquée à la main (pas par le kernel) est refusée", async () => {
    // Le constructeur n'est pas exporté par index.ts ; ici on l'atteint par le fichier source.
    const forged = new DbHandle();

    await expect(ping(forged)).rejects.toThrow(
      new QueryError("Unknown database handle: use ctx.db"),
    );
  });
});
