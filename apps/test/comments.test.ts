/** A6 : commenter un carnet (APP-27), lister ses commentaires (APP-28), en supprimer un (APP-29). */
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

/** Ajoute des commentaires directement en base, avec des dates croissantes (le 1er est le plus ancien). */
async function seedComments(journeyId: number, authorId: number, contents: string[]): Promise<void> {
    for (const [index, content] of contents.entries()) {
        await database.sql.query(
            "INSERT INTO comments (journey_id, author_id, content, created_at) VALUES ($1, $2, $3, $4)",
            [journeyId, authorId, content, new Date(Date.UTC(2026, 0, 1 + index))],
        );
    }
}

function list(journeyId: number | string, query = "", token?: string): Promise<Response> {
    const headers: Record<string, string> = {};
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    return fetch(`${app.base}/v1/journeys/${journeyId}/comments${query}`, { headers });
}

describe("APP-28 : lister les commentaires", () => {
    it("du plus ancien au plus récent, avec le total, sans jeton sur un carnet public", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        // Insérés dans le désordre : c'est la date qui compte, pas l'ordre d'insertion.
        await database.sql.query(
            `INSERT INTO comments (journey_id, author_id, content, created_at)
             VALUES ($1, $2, 'deuxième', '2026-01-02'), ($1, $2, 'premier', '2026-01-01')`,
            [journeyId, lena.id],
        );

        const response = await list(journeyId);

        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toMatchObject({ total: 2, size: 20, offset: 0 });
        expect(body.items.map((item: { content: string }) => item.content)).toEqual(["premier", "deuxième"]);
        expect(body.items[0]).toMatchObject({ author: { id: lena.id, displayName: "Test" } });
    });

    it("pagine avec size et offset, le total reste celui de tout le carnet", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        await seedComments(journeyId, lena.id, ["a", "b", "c", "d", "e"]);

        const body = await (await list(journeyId, "?size=2&offset=2")).json();

        expect(body).toMatchObject({ total: 5, size: 2, offset: 2 });
        expect(body.items.map((item: { content: string }) => item.content)).toEqual(["c", "d"]);
    });

    it("ramène une taille trop grande au maximum (50) au lieu de la refuser", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        const response = await list(journeyId, "?size=1000");

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ size: 50 });
    });

    it("422 sur une pagination illisible", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        for (const query of ["?size=0", "?size=abc", "?offset=-1"]) {
            expect((await list(journeyId, query)).status).toBe(422);
        }
    });

    it("n'affiche ni ne compte les commentaires supprimés", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        await seedComments(journeyId, lena.id, ["gardé", "supprimé"]);
        await database.sql.query("UPDATE comments SET deleted_at = now() WHERE content = 'supprimé'");

        const body = await (await list(journeyId)).json();

        expect(body.total).toBe(1);
        expect(body.items.map((item: { content: string }) => item.content)).toEqual(["gardé"]);
    });

    it("renvoie le contenu échappé", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        await seedComments(journeyId, lena.id, ["<img src=x onerror=alert(1)>"]);

        const body = await (await list(journeyId)).json();

        expect(body.items[0].content).toBe("&lt;img src=x onerror=alert(1)&gt;");
    });

    it("carnet privé : 200 pour sa propriétaire, 404 sans jeton ou pour une autre personne", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id, "private");

        expect((await list(journeyId, "", lena.token)).status).toBe(200);
        expect((await list(journeyId)).status).toBe(404);
        expect((await list(journeyId, "", other.token)).status).toBe(404);
    });

    it("404 sur un carnet inexistant ou un identifiant illisible", async () => {
        expect((await list(999999)).status).toBe(404);
        expect((await list("abc")).status).toBe(404);
    });

    it("401 avec un jeton invalide, même sur un carnet public", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        expect((await list(journeyId, "", "faux-jeton")).status).toBe(401);
    });

    it("405 avec l'en-tête Allow sur une méthode non prévue : GET et POST cohabitent sur le chemin", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        const response = await fetch(`${app.base}/v1/journeys/${journeyId}/comments`, { method: "PUT" });

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toContain("GET");
        expect(response.headers.get("allow")).toContain("POST");
    });
});

/** Un commentaire de `authorId` sur le carnet, et son id. */
async function commentOf(journeyId: number, authorId: number, content = "Coucou"): Promise<number> {
    const { rows } = await database.sql.query<{ id: number }>(
        "INSERT INTO comments (journey_id, author_id, content) VALUES ($1, $2, $3) RETURNING id",
        [journeyId, authorId, content],
    );
    return rows[0]?.id ?? 0;
}

/** La ligne du commentaire en base, supprimé ou non. */
async function commentRow(commentId: number): Promise<{ journey_id: number; deleted_at: Date | null } | undefined> {
    const { rows } = await database.sql.query<{ journey_id: number; deleted_at: Date | null }>(
        "SELECT journey_id, deleted_at FROM comments WHERE id = $1",
        [commentId],
    );
    return rows[0];
}

function remove(journeyId: number | string, commentId: number | string, token?: string): Promise<Response> {
    const headers: Record<string, string> = {};
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    return fetch(`${app.base}/v1/journeys/${journeyId}/comments/${commentId}`, { method: "DELETE", headers });
}

describe("APP-29 : supprimer un commentaire (suppression logique)", () => {
    it("204 pour l'auteur : la ligne reste en base, rattachée au carnet, mais disparaît des listes", async () => {
        const lena = await createUser(database);
        const reader = await createUser(database, "lectrice@example.com");
        const journeyId = await journeyOf(lena.id, "public");
        const commentId = await commentOf(journeyId, reader.id);

        const response = await remove(journeyId, commentId, reader.token);

        expect(response.status).toBe(204);
        expect(await response.text()).toBe("");
        const row = await commentRow(commentId);
        expect(row?.journey_id).toBe(journeyId);
        expect(row?.deleted_at).toBeInstanceOf(Date);
        expect(await (await list(journeyId)).json()).toMatchObject({ total: 0, items: [] });
    });

    it("disparaît aussi du compteur et des commentaires du détail du carnet (v1 et v2)", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        await commentOf(journeyId, lena.id, "gardé");
        const commentId = await commentOf(journeyId, lena.id, "supprimé");

        await remove(journeyId, commentId, lena.token);

        expect(await (await fetch(`${app.base}/v1/journeys/${journeyId}`)).json()).toMatchObject({ commentCount: 1 });
        const v2 = await (await fetch(`${app.base}/v2/journeys/${journeyId}`)).json();
        expect(v2.comments.map((item: { content: string }) => item.content)).toEqual(["gardé"]);
    });

    it("204 pour la propriétaire du carnet, sur le commentaire de quelqu'un d'autre", async () => {
        const lena = await createUser(database);
        const reader = await createUser(database, "lectrice@example.com");
        const journeyId = await journeyOf(lena.id, "public");
        const commentId = await commentOf(journeyId, reader.id);

        expect((await remove(journeyId, commentId, lena.token)).status).toBe(204);
        expect((await commentRow(commentId))?.deleted_at).toBeInstanceOf(Date);
    });

    it("404 pour une troisième personne, et le commentaire reste visible", async () => {
        const lena = await createUser(database);
        const reader = await createUser(database, "lectrice@example.com");
        const stranger = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id, "public");
        const commentId = await commentOf(journeyId, reader.id);

        const response = await remove(journeyId, commentId, stranger.token);

        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND", message: "Comment not found" } });
        expect((await commentRow(commentId))?.deleted_at).toBeNull();
    });

    it("404 sur un commentaire déjà supprimé : la date de suppression ne change pas", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        const commentId = await commentOf(journeyId, lena.id);
        await remove(journeyId, commentId, lena.token);
        const first = (await commentRow(commentId))?.deleted_at;

        expect((await remove(journeyId, commentId, lena.token)).status).toBe(404);
        expect((await commentRow(commentId))?.deleted_at).toEqual(first);
    });

    it("404 si le commentaire appartient à un autre carnet que celui du chemin", async () => {
        const lena = await createUser(database);
        const first = await journeyOf(lena.id, "public");
        const second = await journeyOf(lena.id, "public");
        const commentId = await commentOf(second, lena.id);

        expect((await remove(first, commentId, lena.token)).status).toBe(404);
        expect((await commentRow(commentId))?.deleted_at).toBeNull();
    });

    it("404 sur un commentaire inexistant ou des identifiants illisibles", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        const commentId = await commentOf(journeyId, lena.id);

        expect((await remove(journeyId, 999999, lena.token)).status).toBe(404);
        expect((await remove(journeyId, "abc", lena.token)).status).toBe(404);
        expect((await remove("abc", commentId, lena.token)).status).toBe(404);
    });

    it("401 sans jeton", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        const commentId = await commentOf(journeyId, lena.id);

        expect((await remove(journeyId, commentId)).status).toBe(401);
        expect((await commentRow(commentId))?.deleted_at).toBeNull();
    });
});
