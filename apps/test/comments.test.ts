/** A6 : commenter un carnet (APP-27). */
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

/** Un carnet de `authorId`, public ou privé. */
async function journeyOf(authorId: number, visibility: "public" | "private"): Promise<number> {
    const { rows } = await database.sql.query<{ id: number }>(
        "INSERT INTO journeys (author_id, title, visibility) VALUES ($1, 'Lisbonne', $2) RETURNING id",
        [authorId, visibility],
    );
    return rows[0]?.id ?? 0;
}

/** Les commentaires enregistrés en base pour ce carnet, tels quels. */
async function storedComments(journeyId: number): Promise<Record<string, unknown>[]> {
    const { rows } = await database.sql.query<Record<string, unknown>>(
        "SELECT author_id, content FROM comments WHERE journey_id = $1 ORDER BY id",
        [journeyId],
    );
    return rows;
}

function comment(journeyId: number | string, body: unknown, token?: string): Promise<Response> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    return fetch(`${app.base}/v1/journeys/${journeyId}/comments`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    });
}

describe("APP-27 : commenter un carnet", () => {
    it("201 sur le carnet public de quelqu'un d'autre, avec l'auteur déduit du jeton", async () => {
        const lena = await createUser(database);
        const reader = await createUser(database, "lectrice@example.com");
        const journeyId = await journeyOf(lena.id, "public");

        const response = await comment(journeyId, { content: "  Superbe voyage  " }, reader.token);

        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({
            id: expect.any(Number),
            content: "Superbe voyage",
            createdAt: expect.any(String),
            author: { id: reader.id, displayName: "Test" },
        });
        expect(await storedComments(journeyId)).toEqual([{ author_id: reader.id, content: "Superbe voyage" }]);
    });

    it("201 sur son propre carnet privé", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "private");

        expect((await comment(journeyId, { content: "Note pour moi" }, lena.token)).status).toBe(201);
    });

    it("enregistre le texte brut et le renvoie échappé", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        const response = await comment(journeyId, { content: "<script>alert(1)</script>" }, lena.token);

        expect(await response.json()).toMatchObject({ content: "&lt;script&gt;alert(1)&lt;/script&gt;" });
        expect(await storedComments(journeyId)).toEqual([{ author_id: lena.id, content: "<script>alert(1)</script>" }]);
    });

    it("ignore un author_id envoyé dans le corps (§ 3.4)", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id, "public");

        await comment(journeyId, { content: "Coucou", author_id: other.id, authorId: other.id }, lena.token);

        expect(await storedComments(journeyId)).toEqual([{ author_id: lena.id, content: "Coucou" }]);
    });

    it("404 sur le carnet privé de quelqu'un d'autre, comme sur un carnet inexistant", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id, "private");

        const hidden = await comment(journeyId, { content: "Coucou" }, other.token);
        const missing = await comment(999999, { content: "Coucou" }, other.token);

        expect(hidden.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(await hidden.json()).toEqual(await missing.json());
        expect(await storedComments(journeyId)).toEqual([]);
    });

    it("404 sur un identifiant illisible", async () => {
        const lena = await createUser(database);

        expect((await comment("abc", { content: "Coucou" }, lena.token)).status).toBe(404);
    });

    it("422 sur un contenu vide, ou fait seulement d'espaces, ou trop long", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        for (const content of ["", "   ", "x".repeat(2001)]) {
            const response = await comment(journeyId, { content }, lena.token);
            expect(response.status).toBe(422);
            expect(await response.json()).toMatchObject({
                error: { code: "VALIDATION_FAILED", details: [{ field: "content" }] },
            });
        }
        expect(await storedComments(journeyId)).toEqual([]);
    });

    it("401 sans jeton", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        expect((await comment(journeyId, { content: "Coucou" })).status).toBe(401);
        expect(await storedComments(journeyId)).toEqual([]);
    });
});
