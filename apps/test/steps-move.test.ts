/** APP-26 : déplacer une étape (PATCH /v1/journeys/{journeyId}/steps/{stepId}/position, JSON). */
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

/** Un carnet de `authorId` avec ses étapes ; renvoie l'id du carnet et l'id de chaque étape par titre. */
async function journeyWithSteps(authorId: number, titles: string[]): Promise<{ journeyId: number; step: Record<string, number> }> {
    const { rows } = await database.sql.query<{ id: number }>(
        "INSERT INTO journeys (author_id, title) VALUES ($1, 'Lisbonne') RETURNING id",
        [authorId],
    );
    const journeyId = rows[0]?.id ?? 0;
    const step: Record<string, number> = {};
    for (const [index, title] of titles.entries()) {
        const inserted = await database.sql.query<{ id: number }>(
            "INSERT INTO steps (journey_id, title, position) VALUES ($1, $2, $3) RETURNING id",
            [journeyId, title, index + 1],
        );
        step[title] = inserted.rows[0]?.id ?? 0;
    }
    return { journeyId, step };
}

/** Les étapes du carnet, « titre:position », dans l'ordre d'affichage. */
async function steps(journeyId: number): Promise<string[]> {
    const { rows } = await database.sql.query<{ title: string; position: number }>(
        "SELECT title, position FROM steps WHERE journey_id = $1 ORDER BY position, id",
        [journeyId],
    );
    return rows.map((row) => `${row.title}:${row.position}`);
}

function move(journeyId: number, stepId: number | string, body: unknown, token?: string): Promise<Response> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    return fetch(`${app.base}/v1/journeys/${journeyId}/steps/${stepId}/position`, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
    });
}

describe("APP-26 : déplacer une étape", () => {
    it("vers le bas : les étapes entre l'ancienne et la nouvelle place remontent d'un cran", async () => {
        const lena = await createUser(database);
        const { journeyId, step } = await journeyWithSteps(lena.id, ["A", "B", "C", "D"]);

        const response = await move(journeyId, step["A"] ?? 0, { position: 3 }, lena.token);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: step["A"], journeyId, position: 3 });
        expect(await steps(journeyId)).toEqual(["B:1", "C:2", "A:3", "D:4"]);
    });

    it("vers le haut : les étapes entre la nouvelle et l'ancienne place descendent d'un cran", async () => {
        const lena = await createUser(database);
        const { journeyId, step } = await journeyWithSteps(lena.id, ["A", "B", "C", "D"]);

        await move(journeyId, step["D"] ?? 0, { position: 2 }, lena.token);

        expect(await steps(journeyId)).toEqual(["A:1", "D:2", "B:3", "C:4"]);
    });

    it("une position trop grande envoie l'étape à la dernière place", async () => {
        const lena = await createUser(database);
        const { journeyId, step } = await journeyWithSteps(lena.id, ["A", "B", "C"]);

        const response = await move(journeyId, step["A"] ?? 0, { position: 99 }, lena.token);

        expect(await response.json()).toMatchObject({ position: 3 });
        expect(await steps(journeyId)).toEqual(["B:1", "C:2", "A:3"]);
    });

    it("à sa propre place, rien ne change", async () => {
        const lena = await createUser(database);
        const { journeyId, step } = await journeyWithSteps(lena.id, ["A", "B"]);

        expect((await move(journeyId, step["B"] ?? 0, { position: 2 }, lena.token)).status).toBe(200);
        expect(await steps(journeyId)).toEqual(["A:1", "B:2"]);
    });

    it("404 sur le carnet d'une autre personne, et l'ordre ne bouge pas", async () => {
        const owner = await createUser(database, "owner@example.com");
        const intruder = await createUser(database, "intruder@example.com");
        const { journeyId, step } = await journeyWithSteps(owner.id, ["A", "B"]);

        const response = await move(journeyId, step["A"] ?? 0, { position: 2 }, intruder.token);

        expect(response.status).toBe(404);
        expect(await steps(journeyId)).toEqual(["A:1", "B:2"]);
    });

    it("404 pour une étape d'un autre carnet, même si on possède les deux carnets", async () => {
        const lena = await createUser(database);
        const first = await journeyWithSteps(lena.id, ["A", "B"]);
        const second = await journeyWithSteps(lena.id, ["X"]);

        const response = await move(first.journeyId, second.step["X"] ?? 0, { position: 1 }, lena.token);

        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND", message: "Step not found" } });
        expect(await steps(first.journeyId)).toEqual(["A:1", "B:2"]);
        expect(await steps(second.journeyId)).toEqual(["X:1"]);
    });

    it("404 pour une étape inexistante ou un identifiant illisible", async () => {
        const lena = await createUser(database);
        const { journeyId } = await journeyWithSteps(lena.id, ["A"]);

        expect((await move(journeyId, 999, { position: 1 }, lena.token)).status).toBe(404);
        expect((await move(journeyId, "abc", { position: 1 }, lena.token)).status).toBe(404);
    });

    it("422 si la position est invalide (validée par le kernel avant le contrôleur)", async () => {
        const lena = await createUser(database);
        const { journeyId, step } = await journeyWithSteps(lena.id, ["A", "B"]);

        const response = await move(journeyId, step["A"] ?? 0, { position: 0 }, lena.token);

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ error: { details: [expect.objectContaining({ field: "position" })] } });
        expect(await steps(journeyId)).toEqual(["A:1", "B:2"]);
    });

    it("401 sans jeton", async () => {
        const lena = await createUser(database);
        const { journeyId, step } = await journeyWithSteps(lena.id, ["A", "B"]);

        expect((await move(journeyId, step["A"] ?? 0, { position: 2 })).status).toBe(401);
    });
});
