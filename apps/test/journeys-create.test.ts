/** APP-22 : créer un carnet (POST /v1/journeys, multipart), à travers un vrai kernel et une vraie base. */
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

/** Un PNG minuscule : seuls le type annoncé et la taille comptent pour le stockage. */
const PNG = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

/** Envoie un formulaire à POST /v1/journeys, avec ou sans jeton. */
function post(form: FormData, token?: string): Promise<Response> {
    const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
    return fetch(`${app.base}/v1/journeys`, { method: "POST", headers, body: form });
}

/** Un formulaire avec ces champs texte. */
function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.append(name, value);
    return data;
}

/** Les carnets en base, pour vérifier ce qui a été (ou non) écrit. */
async function journeys(): Promise<Record<string, unknown>[]> {
    return (await database.sql.query("SELECT * FROM journeys ORDER BY id")).rows;
}

describe("APP-22 : créer un carnet", () => {
    it("crée le carnet avec sa couverture : 201, auteur = l'utilisateur du jeton", async () => {
        const lena = await createUser(database);
        const data = form({ title: "Lisbonne", summary: "Cinq jours", visibility: "public" });
        data.append("cover", PNG, "../../etc/passwd.png");

        const response = await post(data, lena.token);
        const body: unknown = await response.json();

        expect(response.status).toBe(201);
        expect(body).toMatchObject({
            id: 1,
            authorId: lena.id,
            title: "Lisbonne",
            summary: "Cinq jours",
            visibility: "public",
        });
        // La couverture est rangée sous un nom généré, jamais celui du client.
        const files = await readdir(app.uploadsDir);
        expect(files).toHaveLength(1);
        expect(files[0]).toMatch(/^[0-9a-f-]{36}\.png$/);
        expect(body).toMatchObject({ coverPath: files[0] });
        expect(await journeys()).toMatchObject([{ author_id: lena.id, cover_path: files[0] }]);
    });

    it("ignore un author_id envoyé dans le formulaire : l'auteur vient du jeton (§ 3.4)", async () => {
        const lena = await createUser(database, "lena@example.com");
        const other = await createUser(database, "other@example.com");

        const response = await post(form({ title: "Rome", author_id: String(other.id), authorId: String(other.id) }), lena.token);

        expect(response.status).toBe(201);
        expect(await journeys()).toMatchObject([{ author_id: lena.id }]);
    });

    it("sans couverture ni champs facultatifs : privé, résumé vide, coverPath null", async () => {
        const lena = await createUser(database);

        const response = await post(form({ title: "Porto" }), lena.token);

        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({ summary: "", visibility: "private", coverPath: null });
    });

    it("401 sans jeton, et rien n'est créé", async () => {
        const response = await post(form({ title: "Porto" }));

        expect(response.status).toBe(401);
        expect(await journeys()).toEqual([]);
    });

    it("422 champ par champ si les champs sont invalides, sans écrire la couverture sur le disque", async () => {
        const lena = await createUser(database);
        const data = form({ title: "   ", visibility: "secret" });
        data.append("cover", PNG, "cover.png");

        const response = await post(data, lena.token);

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
            error: {
                code: "VALIDATION_FAILED",
                details: [expect.objectContaining({ field: "title" }), expect.objectContaining({ field: "visibility" })],
            },
        });
        expect(await readdir(app.uploadsDir)).toEqual([]);
        expect(await journeys()).toEqual([]);
    });

    it("415 si la couverture n'est pas d'un type autorisé, et rien n'est créé", async () => {
        const lena = await createUser(database);
        const data = form({ title: "Porto" });
        data.append("cover", new Blob(["GIF89a"], { type: "image/gif" }), "cover.gif");

        const response = await post(data, lena.token);

        expect(response.status).toBe(415);
        expect(await journeys()).toEqual([]);
    });

    it("400 si deux couvertures sont envoyées", async () => {
        const lena = await createUser(database);
        const data = form({ title: "Porto" });
        data.append("cover", PNG, "a.png");
        data.append("cover", PNG, "b.png");

        const response = await post(data, lena.token);

        expect(response.status).toBe(400);
        expect(await journeys()).toEqual([]);
    });

    it("415 pour un corps JSON : la création se fait en multipart", async () => {
        const lena = await createUser(database);

        const response = await fetch(`${app.base}/v1/journeys`, {
            method: "POST",
            headers: { authorization: `Bearer ${lena.token}`, "content-type": "application/json" },
            body: JSON.stringify({ title: "Porto" }),
        });

        expect(response.status).toBe(415);
        expect(await journeys()).toEqual([]);
    });
});
