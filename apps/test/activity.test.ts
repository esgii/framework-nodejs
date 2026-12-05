/** BON-01 : le fil d'activité d'un carnet, suivi en direct en Server-Sent Events (§ 4.1). */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, createUser, startApp, type TestApp, type TestDatabase } from "./support/app.js";

let database: TestDatabase;
let app: TestApp;
/** Les flux ouverts par un test : coupés après lui. */
const controllers: AbortController[] = [];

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
    for (const controller of controllers.splice(0)) controller.abort();
    await app.stop();
    vi.restoreAllMocks();
});

async function journeyOf(authorId: number, visibility: "public" | "private"): Promise<number> {
    const { rows } = await database.sql.query<{ id: number }>(
        "INSERT INTO journeys (author_id, title, visibility) VALUES ($1, 'Lisbonne', $2) RETURNING id",
        [authorId, visibility],
    );
    return rows[0]?.id ?? 0;
}

function auth(token?: string): Record<string, string> {
    return token === undefined ? {} : { authorization: `Bearer ${token}` };
}

/** Un lecteur connecté au fil d'un carnet : il lit le texte reçu au fur et à mesure. */
interface Reader {
    readonly response: Response;
    /** Attend qu'un événement de ce nom soit arrivé, et renvoie ses données (JSON). */
    next(event: string): Promise<unknown>;
}

async function listen(journeyId: number | string, token?: string): Promise<Reader> {
    const controller = new AbortController();
    controllers.push(controller);
    const response = await fetch(`${app.base}/v1/journeys/${journeyId}/events`, {
        headers: auth(token),
        signal: controller.signal,
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    return {
        response,
        async next(event) {
            if (reader === undefined) throw new Error("pas de corps");
            const marker = `event: ${event}\ndata: `;
            while (!buffer.includes(marker) || !buffer.slice(buffer.indexOf(marker)).includes("\n\n")) {
                const { value, done } = await reader.read();
                if (done) throw new Error(`flux terminé sans « ${event} »`);
                buffer += decoder.decode(value);
            }
            const start = buffer.indexOf(marker) + marker.length;
            const end = buffer.indexOf("\n\n", start);
            const data: unknown = JSON.parse(buffer.slice(start, end));
            buffer = buffer.slice(end + 2);
            return data;
        },
    };
}

/** Publie un commentaire sur le carnet. */
async function comment(journeyId: number, content: string, token: string): Promise<Response> {
    return fetch(`${app.base}/v1/journeys/${journeyId}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json", ...auth(token) },
        body: JSON.stringify({ content }),
    });
}

describe("BON-01 : le fil d'activité d'un carnet", () => {
    it("ouvre un flux Server-Sent Events sur un carnet public, sans jeton", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");

        const { response } = await listen(journeyId);

        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
        expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    });

    it("un nouveau commentaire arrive en direct chez les lecteurs, échappé comme dans la réponse", async () => {
        const lena = await createUser(database);
        const reader = await createUser(database, "lectrice@example.com");
        const journeyId = await journeyOf(lena.id, "public");
        const first = await listen(journeyId);
        const second = await listen(journeyId, lena.token);

        const created = await comment(journeyId, "<b>Superbe</b>", reader.token);
        const body = await created.json();

        expect(await first.next("comment.created")).toEqual(body);
        expect(await second.next("comment.created")).toEqual(body);
        expect(body).toMatchObject({ content: "&lt;b&gt;Superbe&lt;/b&gt;", author: { id: reader.id } });
    });

    it("une nouvelle étape arrive en direct", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        const reader = await listen(journeyId);
        const form = new FormData();
        form.append("title", "Belém");
        form.append("position", "1");

        const created = await fetch(`${app.base}/v1/journeys/${journeyId}/steps`, {
            method: "POST",
            headers: auth(lena.token),
            body: form,
        });

        expect(created.status).toBe(201);
        expect(await reader.next("step.created")).toEqual(await created.json());
    });

    it("un commentaire supprimé est annoncé avec son id", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        const { id } = await (await comment(journeyId, "Oups", lena.token)).json();
        const reader = await listen(journeyId);

        const removed = await fetch(`${app.base}/v1/journeys/${journeyId}/comments/${id}`, {
            method: "DELETE",
            headers: auth(lena.token),
        });

        expect(removed.status).toBe(204);
        expect(await reader.next("comment.deleted")).toEqual({ id });
    });

    it("chaque carnet a sa salle : l'activité d'un autre carnet n'arrive pas", async () => {
        const lena = await createUser(database);
        const watched = await journeyOf(lena.id, "public");
        const other = await journeyOf(lena.id, "public");
        const reader = await listen(watched);

        await comment(other, "Ailleurs", lena.token);
        await comment(watched, "Ici", lena.token);

        // Le premier événement reçu est celui du carnet suivi.
        expect(await reader.next("comment.created")).toMatchObject({ content: "Ici" });
    });

    it("carnet privé : ouvert pour sa propriétaire, 404 sans jeton ou pour une autre personne", async () => {
        const lena = await createUser(database);
        const other = await createUser(database, "autre@example.com");
        const journeyId = await journeyOf(lena.id, "private");

        expect((await listen(journeyId, lena.token)).response.status).toBe(200);
        expect((await listen(journeyId)).response.status).toBe(404);
        // Refusé AVANT d'ouvrir le flux : une réponse JSON ordinaire, au format d'erreur unique.
        const refused = await fetch(`${app.base}/v1/journeys/${journeyId}/events`, { headers: auth(other.token) });
        expect(refused.status).toBe(404);
        expect(await refused.json()).toMatchObject({ error: { code: "NOT_FOUND", message: "Journey not found" } });
    });

    it("404 sur un carnet inexistant ou un identifiant illisible", async () => {
        expect((await listen(999999)).response.status).toBe(404);
        expect((await listen("abc")).response.status).toBe(404);
    });

    it("l'arrêt de l'app ferme les flux ouverts au lieu de les attendre", async () => {
        const lena = await createUser(database);
        const journeyId = await journeyOf(lena.id, "public");
        const reader = await listen(journeyId);

        await app.stop();

        await expect(reader.next("comment.created")).rejects.toThrow("flux terminé");
        // afterEach rappelle stop() : il doit le supporter.
    });
});
