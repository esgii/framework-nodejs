/** APP-25 : ajouter une étape (POST /v1/journeys/{journeyId}/steps, multipart). */
import { readdir } from "node:fs/promises";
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

const PNG = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

/** Un carnet appartenant à `authorId`, avec des étapes déjà placées (titres dans l'ordre). */
async function journeyWithSteps(authorId: number, titles: string[] = []): Promise<number> {
    const { rows } = await database.sql.query<{ id: number }>(
        "INSERT INTO journeys (author_id, title) VALUES ($1, 'Lisbonne') RETURNING id",
        [authorId],
    );
    const journeyId = rows[0]?.id ?? 0;
    for (const [index, title] of titles.entries()) {
        await database.sql.query("INSERT INTO steps (journey_id, title, position) VALUES ($1, $2, $3)", [journeyId, title, index + 1]);
    }
    return journeyId;
}

/** Les étapes du carnet, « titre:position », dans l'ordre d'affichage. */
async function steps(journeyId: number): Promise<string[]> {
    const { rows } = await database.sql.query<{ title: string; position: number }>(
        "SELECT title, position FROM steps WHERE journey_id = $1 ORDER BY position, id",
        [journeyId],
    );
    return rows.map((row) => `${row.title}:${row.position}`);
}

function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.append(name, value);
    return data;
}

function post(journeyId: number | string, data: FormData, token?: string): Promise<Response> {
    const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
    return fetch(`${app.base}/v1/journeys/${journeyId}/steps`, { method: "POST", headers, body: data });
}

describe("APP-25 : ajouter une étape", () => {
    it("ajoute l'étape avec sa photo : 201, nom de fichier généré, date telle qu'envoyée", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyWithSteps(lena.id);
        const data = form({ title: "Belém", position: "1", date: "2026-05-01" });
        data.append("photo", PNG, "tour.png");

        const response = await post(journeyId, data, lena.token);

        expect(response.status).toBe(201);
        const files = await readdir(app.uploadsDir);
        expect(files).toEqual([expect.stringMatching(/^[0-9a-f-]{36}\.png$/)]);
        expect(await response.json()).toEqual({
            id: 1,
            journeyId,
            title: "Belém",
            description: "",
            position: 1,
            date: "2026-05-01",
            photoPath: files[0],
        });
    });

    it("insérée au milieu, l'étape prend sa place et les suivantes descendent d'un cran", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyWithSteps(lena.id, ["A", "B", "C"]);

        const response = await post(journeyId, form({ title: "New", position: "2" }), lena.token);

        expect(response.status).toBe(201);
        expect(await steps(journeyId)).toEqual(["A:1", "New:2", "B:3", "C:4"]);
    });

    it("une position trop grande place l'étape à la fin, sans trou", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyWithSteps(lena.id, ["A", "B"]);

        const response = await post(journeyId, form({ title: "New", position: "10" }), lena.token);

        expect(await response.json()).toMatchObject({ position: 3 });
        expect(await steps(journeyId)).toEqual(["A:1", "B:2", "New:3"]);
    });

    it("404 sur le carnet d'une autre personne, comme sur un carnet inexistant, sans rien écrire", async () => {
        const owner = await createUser(database, "owner@example.com");
        const intruder = await createUser(database, "intruder@example.com");
        const journeyId = await journeyWithSteps(owner.id, ["A"]);
        const data = form({ title: "Piratée", position: "1" });
        data.append("photo", PNG, "x.png");

        const other = await post(journeyId, data, intruder.token);
        const missing = await post(999, form({ title: "X", position: "1" }), intruder.token);

        expect(other.status).toBe(404);
        expect(missing.status).toBe(404);
        // Même réponse : impossible de savoir si le carnet existe.
        expect(await other.json()).toEqual(await missing.json());
        expect(await steps(journeyId)).toEqual(["A:1"]);
        expect(await readdir(app.uploadsDir)).toEqual([]);
    });

    it("404 pour un identifiant illisible", async () => {
        const lena = await createUser(database);

        const response = await post("abc", form({ title: "X", position: "1" }), lena.token);

        expect(response.status).toBe(404);
    });

    it("422 si les champs sont invalides, sans écrire la photo", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyWithSteps(lena.id);
        const data = form({ title: "", position: "0", date: "1er mai" });
        data.append("photo", PNG, "x.png");

        const response = await post(journeyId, data, lena.token);

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
            error: {
                details: [
                    expect.objectContaining({ field: "title" }),
                    expect.objectContaining({ field: "position" }),
                    expect.objectContaining({ field: "date" }),
                ],
            },
        });
        expect(await readdir(app.uploadsDir)).toEqual([]);
        expect(await steps(journeyId)).toEqual([]);
    });

    it("400 si deux photos sont envoyées", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyWithSteps(lena.id);
        const data = form({ title: "X", position: "1" });
        data.append("photo", PNG, "a.png");
        data.append("photo", PNG, "b.png");

        expect((await post(journeyId, data, lena.token)).status).toBe(400);
    });

    it("401 sans jeton", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyWithSteps(lena.id);

        expect((await post(journeyId, form({ title: "X", position: "1" }))).status).toBe(401);
    });
});
