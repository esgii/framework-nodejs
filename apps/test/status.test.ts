/**
 * APP-43 : la route d'état, testée à travers un vrai kernel :
 * 200 quand la base de test répond, 503 quand l'adresse de la base ne mène nulle part.
 */
import { createServer } from "node:http";
import { createKernel, Route, type FrameworkConfig, type Kernel } from "@carnet/framework";
import { afterEach, describe, expect, it, vi } from "vitest";
import { status } from "../api/src/controllers/status.js";

const TEST_URL =
    process.env["TEST_DATABASE_URL"] ??
    "postgres://postgres:test@localhost:5432/test";

/** Réserve un port libre auprès du système, puis le relâche pour le donner au kernel. */
async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (address === null || typeof address === "string") throw new Error("no port");
    return address.port;
}

const kernels: Kernel[] = [];

/** Démarre un kernel qui ne sert que la route d'état, branché sur `databaseUrl`. */
async function boot(databaseUrl: string): Promise<string> {
    const port = await freePort();
    Route.get("/status", status);
    const config: FrameworkConfig = {
        env: "production",
        server: { host: "127.0.0.1", port, bodyLimitBytes: 1000 },
        database: { url: databaseUrl },
        auth: { jwtSecret: "x".repeat(32), jwtTtlSeconds: 3600, bcryptCost: 12 },
        cors: { enabled: false, origins: [] },
        uploads: { dir: "uploads", maxBytes: 1000, allowedTypes: ["image/png"] },
        securityHeaders: {},
        rateLimit: { max: 100, windowMs: 60_000 },
        compression: { thresholdBytes: 1024 },
        api: { defaultVersion: "v1" },
    };
    const kernel = createKernel(config);
    kernels.push(kernel);
    await kernel.start();
    return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
    await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
    vi.restoreAllMocks();
});

describe("APP-43 : route d'état", () => {
    it("répond 200 { status: 'ok' } quand la base répond", async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const base = await boot(TEST_URL);

        const response = await fetch(`${base}/v1/status`);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: "ok" });
    });

    it("répond 503 au format d'erreur unique quand la base ne répond pas, sans détail interne", async () => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        // Le port 1 n'a jamais de PostgreSQL : la connexion est refusée.
        const base = await boot("postgres://postgres:test@127.0.0.1:1/test");

        const response = await fetch(`${base}/v1/status`);
        const body: unknown = await response.json();

        expect(response.status).toBe(503);
        expect(body).toEqual({
            error: { code: "SERVICE_UNAVAILABLE", message: "Database unavailable", details: [] },
        });
        expect(JSON.stringify(body)).not.toContain("127.0.0.1:1");
    });
});
