/** APP-24 : modifier (PATCH, JSON) ou supprimer (DELETE) un carnet, seulement par sa propriétaire. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, createUser, startApp, type TestApp, type TestDatabase } from "./support/app.js";

let database: TestDatabase;
let app: TestApp;

beforeAll(async () => {
    database = await createTestDatabase();
});
afterAll(async () => {
    await database.drop();
});
beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await database.reset();
    app = await startApp(database);
});
afterEach(async () => {
    await app.stop();
    vi.restoreAllMocks();
});

/** Un carnet de `authorId`, avec un titre, un résumé et une date de modification ancienne. */
async function journeyOf(authorId: number): Promise<number> {
    const { rows } = await database.sql.query<{ id: number }>(
        `INSERT INTO journeys (author_id, title, summary, visibility, updated_at)
         VALUES ($1, 'Lisbonne', 'Trois jours', 'private', '2020-01-01') RETURNING id`,
        [authorId],
    );
    return rows[0]?.id ?? 0;
}

async function journeyRow(journeyId: number): Promise<Record<string, unknown> | undefined> {
    const { rows } = await database.sql.query<Record<string, unknown>>("SELECT * FROM journeys WHERE id = $1", [journeyId]);
    return rows[0];
}

async function count(table: string, journeyId: number): Promise<number> {
    const { rows } = await database.sql.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE journey_id = $1`,
        [journeyId],
    );
    return rows[0]?.n ?? 0;
}

function send(method: string, journeyId: number | string, token?: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    return fetch(`${app.base}/v1/journeys/${journeyId}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

describe("APP-24 : modifier un carnet", () => {
    it("ne change que les champs envoyés et met à jour la date de modification", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id);

        const response = await send("PATCH", journeyId, lena.token, { title: "Porto", visibility: "public" });

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
            id: journeyId,
            authorId: lena.id,
            title: "Porto",
            summary: "Trois jours",
            visibility: "public",
        });
        const row = await journeyRow(journeyId);
        expect(row).toMatchObject({ title: "Porto", summary: "Trois jours", visibility: "public" });
        expect(row?.["updated_at"]).not.toEqual(new Date("2020-01-01"));
    });

    it("ignore un author_id envoyé dans le corps (§ 3.4)", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id);

        await send("PATCH", journeyId, lena.token, { title: "Porto", author_id: other.id, authorId: other.id });

        expect(await journeyRow(journeyId)).toMatchObject({ author_id: lena.id, title: "Porto" });
    });

    it("422 sur un champ invalide, et rien n'est modifié", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id);

        const response = await send("PATCH", journeyId, lena.token, { visibility: "secret" });

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
        expect(await journeyRow(journeyId)).toMatchObject({ visibility: "private" });
    });

    it("404 sur le carnet d'une autre personne, et rien n'est modifié", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id);

        const response = await send("PATCH", journeyId, other.token, { title: "Volé" });

        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND", message: "Journey not found" } });
        expect(await journeyRow(journeyId)).toMatchObject({ title: "Lisbonne" });
    });

    it("404 sur un carnet inexistant ou un identifiant illisible", async () => {
        const lena = await createUser(database);

        expect((await send("PATCH", 999999, lena.token, { title: "X" })).status).toBe(404);
        expect((await send("PATCH", "abc", lena.token, { title: "X" })).status).toBe(404);
    });

    it("401 sans jeton", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id);

        expect((await send("PATCH", journeyId, undefined, { title: "X" })).status).toBe(401);
    });
});

describe("APP-24 : supprimer un carnet", () => {
    it("204, et les étapes, commentaires et tags partent avec le carnet", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id);
        await database.sql.query("INSERT INTO steps (journey_id, title, position) VALUES ($1, 'A', 1)", [journeyId]);
        await database.sql.query("INSERT INTO comments (journey_id, author_id, content) VALUES ($1, $2, 'Super')", [
            journeyId,
            lena.id,
        ]);

        const response = await send("DELETE", journeyId, lena.token);

        expect(response.status).toBe(204);
        expect(await response.text()).toBe("");
        expect(await journeyRow(journeyId)).toBeUndefined();
        expect(await count("steps", journeyId)).toBe(0);
        expect(await count("comments", journeyId)).toBe(0);
    });

    it("404 sur le carnet d'une autre personne, et le carnet reste", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id);

        const response = await send("DELETE", journeyId, other.token);

        expect(response.status).toBe(404);
        expect(await journeyRow(journeyId)).toBeDefined();
    });

    it("401 sans jeton", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id);

        expect((await send("DELETE", journeyId)).status).toBe(401);
        expect(await journeyRow(journeyId)).toBeDefined();
    });
});
