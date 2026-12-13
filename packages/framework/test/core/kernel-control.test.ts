/** BON-04 : ce que le kernel offre à la CLI (halt, pause, resume, moveTo, status). */
import { createServer } from "node:http";
import { connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameworkConfig } from "../../src/core/config.js";
import { createKernel, type Kernel } from "../../src/core/kernel.js";
import { json } from "../../src/http/response.js";
import { Route } from "../../src/router/route.js";
import { websocket } from "../../src/websocket/upgrade.js";

/** Réserve un port libre auprès du système, puis le relâche pour le donner au kernel. */
async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (address === null || typeof address === "string") throw new Error("pas de port");
    return address.port;
}

function config(port: number): FrameworkConfig {
    return {
        env: "test",
        server: { host: "127.0.0.1", port, bodyLimitBytes: 100 },
        database: { url: "postgres://postgres:test@localhost:5432/test" },
        auth: { jwtSecret: "x".repeat(32), jwtTtlSeconds: 3600, bcryptCost: 12 },
        cors: { enabled: false, origins: [] },
        uploads: { dir: "uploads", maxBytes: 5_000_000, allowedTypes: ["image/png"] },
        securityHeaders: { "X-Frame-Options": "DENY" },
        rateLimit: { max: 100, windowMs: 60_000 },
        compression: { thresholdBytes: 1024 },
        api: { defaultVersion: "v1" },
    };
}

const kernels: Kernel[] = [];

/** Déclare /status et une route WebSocket, crée et démarre un kernel. */
async function boot(): Promise<{ kernel: Kernel; port: number }> {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    Route.get("/status", () => json({ ok: true }));
    Route.get(
        "/live",
        websocket((_ctx, socket) => socket.close(1000, "bye")),
    );
    const port = await freePort();
    const kernel = createKernel(config(port));
    kernels.push(kernel);
    await kernel.start();
    return { kernel, port };
}

afterEach(async () => {
    await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
    vi.restoreAllMocks();
});

/** Envoie une demande de connexion WebSocket brute et renvoie la réponse du serveur. */
function upgrade(port: number): Promise<string> {
    return new Promise((resolve) => {
        const socket = connect(port, "127.0.0.1", () =>
            socket.write(
                "GET /v1/live HTTP/1.1\r\nHost: test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
            ),
        );
        let response = "";
        socket.on("data", (chunk: Buffer) => (response += chunk.toString()));
        socket.on("close", () => resolve(response));
    });
}

describe("BON-04 : start", () => {
    it("un second start ne fait rien : le serveur écoute toujours", async () => {
        const { kernel, port } = await boot();

        await kernel.start();

        expect((await fetch(`http://127.0.0.1:${port}/v1/status`)).status).toBe(200);
    });
});

describe("BON-04 : pause et resume", () => {
    it("en pause : 503 au format d'erreur unique, avec les en-têtes de sécurité", async () => {
        const { kernel, port } = await boot();

        kernel.pause();
        const response = await fetch(`http://127.0.0.1:${port}/v1/status`);

        expect(response.status).toBe(503);
        expect(response.headers.get("x-frame-options")).toBe("DENY");
        expect(await response.json()).toEqual({
            error: { code: "SERVICE_UNAVAILABLE", message: "Server paused", details: [] },
        });
    });

    it("en pause : une demande WebSocket est refusée par un 503, sans connexion", async () => {
        const { kernel, port } = await boot();

        kernel.pause();

        expect(await upgrade(port)).toMatch(/^HTTP\/1\.1 503 /);
    });

    it("resume : les requêtes sont de nouveau traitées", async () => {
        const { kernel, port } = await boot();

        kernel.pause();
        kernel.resume();

        expect((await fetch(`http://127.0.0.1:${port}/v1/status`)).status).toBe(200);
    });
});

describe("BON-04 : halt", () => {
    it("arrête d'écouter sans fermer la base : start relance le serveur", async () => {
        const { kernel, port } = await boot();

        await kernel.halt();
        await expect(fetch(`http://127.0.0.1:${port}/v1/status`)).rejects.toThrow();

        await kernel.start();
        expect((await fetch(`http://127.0.0.1:${port}/v1/status`)).status).toBe(200);
    });

    it("après halt puis start, les signaux ne sont pas écoutés deux fois", async () => {
        const before = process.listenerCount("SIGTERM");
        const { kernel } = await boot();

        await kernel.halt();
        await kernel.start();

        expect(process.listenerCount("SIGTERM")).toBe(before + 1);
    });
});

describe("BON-04 : moveTo et status", () => {
    it("status décrit l'état du serveur", async () => {
        const { kernel, port } = await boot();

        kernel.pause();

        expect(kernel.status()).toEqual({ listening: true, paused: true, port, host: "127.0.0.1" });
    });

    it("serveur en marche : il est relancé sur le nouveau port", async () => {
        const { kernel, port } = await boot();
        const next = await freePort();

        await kernel.moveTo(next, "127.0.0.1");

        await expect(fetch(`http://127.0.0.1:${port}/v1/status`)).rejects.toThrow();
        expect((await fetch(`http://127.0.0.1:${next}/v1/status`)).status).toBe(200);
    });

    it("serveur arrêté : la nouvelle adresse est gardée pour le prochain start", async () => {
        const { kernel } = await boot();
        const next = await freePort();

        await kernel.halt();
        await kernel.moveTo(next, "localhost");

        expect(kernel.status()).toEqual({
            listening: false,
            paused: false,
            port: next,
            host: "localhost",
        });
    });
});