/**
 * APP-44 : la route de métriques, à travers l'app assemblée comme en production (createApp) :
 * statuts, 429 de la limitation de débit, effet de la compression.
 * Les calculs (moyenne, maximum, tailles) sont aussi testés directement sur createMetrics.
 */
import { Readable } from "node:stream";
import { json, NotFoundError, Route, text, type Context, type HttpResponse } from "@carnet/framework";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMetrics } from "../api/src/metrics.js";
import { createTestDatabase, startApp, type TestApp, type TestDatabase } from "./support/app.js";

let database: TestDatabase;
let app: TestApp | undefined;

beforeAll(async () => {
    database = await createTestDatabase();
});
afterAll(async () => {
    await database.drop();
});
beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
    await app?.stop();
    app = undefined;
    vi.restoreAllMocks();
});

async function metrics(base: string): Promise<Record<string, any>> {
    const response = await fetch(`${base}/v1/metrics`);
    expect(response.status).toBe(200);
    return (await response.json()) as Record<string, any>;
}

describe("APP-44 : GET /v1/metrics", () => {
    it("part de zéro : la requête aux métriques n'est comptée qu'une fois finie", async () => {
        app = await startApp(database);

        expect(await metrics(app.base)).toMatchObject({
            requests: { total: 0, byStatus: {}, rateLimited: 0 },
            responseTimeMs: { average: 0, max: 0 },
            compression: { gzippedResponses: 0, bytesBeforeCompression: 0, bytesSent: 0, bytesSaved: 0, ratio: 1 },
        });
    });

    it("compte les requêtes par statut, erreurs comprises", async () => {
        app = await startApp(database);

        await fetch(`${app.base}/v1/status`);
        await fetch(`${app.base}/v1/status`);
        await fetch(`${app.base}/v1/nope`);

        const body = await metrics(app.base);
        expect(body["requests"]).toEqual({ total: 3, byStatus: { "200": 2, "404": 1 }, rateLimited: 0 });
        expect(body["uptimeSeconds"]).toBeGreaterThanOrEqual(0);
    });

    it("compte les 429, et reste lisible quand la limite est atteinte", async () => {
        app = await startApp(database, { rateLimit: { max: 2, windowMs: 60_000 } });

        const statuses: number[] = [];
        for (let i = 0; i < 4; i += 1) statuses.push((await fetch(`${app.base}/v1/status`)).status);

        expect(statuses).toEqual([200, 200, 429, 429]);
        const body = await metrics(app.base);
        expect(body["requests"]).toMatchObject({ total: 4, rateLimited: 2, byStatus: { "200": 2, "429": 2 } });
    });

    it("montre l'effet de la compression sur une grosse réponse", async () => {
        Route.get("/big", () => json({ text: "Lisbonne ".repeat(1000) }));
        app = await startApp(database);

        const gzipped = await fetch(`${app.base}/v1/big`, { headers: { "accept-encoding": "gzip" } });
        expect(gzipped.headers.get("content-encoding")).toBe("gzip");
        await gzipped.text();

        const { compression } = await metrics(app.base);
        expect(compression["gzippedResponses"]).toBe(1);
        expect(compression["bytesBeforeCompression"]).toBeGreaterThan(9000);
        expect(compression["bytesSent"]).toBeLessThan(1000);
        expect(compression["bytesSaved"]).toBe(compression["bytesBeforeCompression"] - compression["bytesSent"]);
        expect(compression["ratio"]).toBeLessThan(0.1);
    });

    it("sans gzip accepté par le client, rien n'est économisé", async () => {
        Route.get("/big", () => json({ text: "Lisbonne ".repeat(1000) }));
        app = await startApp(database);

        await (await fetch(`${app.base}/v1/big`, { headers: { "accept-encoding": "identity" } })).text();

        const { compression } = await metrics(app.base);
        expect(compression).toMatchObject({ gzippedResponses: 0, bytesSaved: 0, ratio: 1 });
    });
});

describe("APP-44 : createMetrics", () => {
    /** Un contexte suffit vide : les middlewares de métriques ne le lisent pas. */
    const ctx = {} as Context;

    /** Fait passer `result` dans record puis measure, comme dans la chaîne de l'app. */
    async function pass(m: ReturnType<typeof createMetrics>, result: () => HttpResponse): Promise<void> {
        await m.record(ctx, () => m.measure(ctx, async () => result())).catch(() => undefined);
    }

    it("calcule la moyenne et le maximum des temps de réponse, et l'uptime", async () => {
        let clock = 0;
        const m = createMetrics(() => clock);
        await m.record(ctx, async () => {
            clock += 10;
            return text("a");
        });
        await m.record(ctx, async () => {
            clock += 25;
            return text("b");
        });
        clock = 5000;

        const body = (await m.show(ctx)).body;
        expect(body).toMatchObject({ uptimeSeconds: 5, responseTimeMs: { average: 17.5, max: 25 } });
    });

    it("compte 500 pour une erreur qui n'est pas une HttpError, et le statut sinon", async () => {
        const m = createMetrics();
        await pass(m, () => {
            throw new Error("bug");
        });
        await pass(m, () => {
            throw new NotFoundError();
        });

        expect((await m.show(ctx)).body).toMatchObject({ requests: { byStatus: { "404": 1, "500": 1 } } });
    });

    it("mesure les corps : texte, Buffer, vide, flux (taille inconnue : 0)", async () => {
        const m = createMetrics();
        await pass(m, () => text("héllo")); // 6 octets : « é » en prend deux
        await pass(m, () => ({ status: 200, headers: {}, body: Buffer.from("abcd") }));
        await pass(m, () => ({ status: 204, headers: {}, body: null }));
        await pass(m, () => ({ status: 200, headers: {}, body: Readable.from(["x"]) }));

        expect((await m.show(ctx)).body).toMatchObject({
            compression: { bytesBeforeCompression: 10, bytesSent: 10, ratio: 1 },
        });
    });
});
