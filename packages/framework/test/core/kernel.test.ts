import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameworkConfig } from "../../src/core/config.js";
import { createKernel, type Kernel } from "../../src/core/kernel.js";
import { ConfigError } from "../../src/core/validate-config.js";
import { ping } from "../../src/db/handle.js";
import { json } from "../../src/http/response.js";
import { sse } from "../../src/http/sse.js";
import { RouteError } from "../../src/router/errors.js";
import { Route } from "../../src/router/route.js";
import { v } from "../../src/validation/index.js";
import type { Middleware } from "../../src/types.js";

/** Réserve un port libre auprès du système, puis le relâche pour le donner au kernel. */
async function freePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (address === null || typeof address === "string") throw new Error("pas de port");
    return address.port;
}

/** Une config valide ; `overrides` remplace des parties entières (server, env…). */
function config(port: number, overrides: Partial<FrameworkConfig> = {}): FrameworkConfig {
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
        ...overrides,
    };
}

/** Les kernels créés par un test, arrêtés après lui : aucun serveur ne survit au test. */
const kernels: Kernel[] = [];

/** Crée et démarre un kernel ; renvoie l'adresse de base, ex. http://127.0.0.1:51234 */
async function boot(overrides: Partial<FrameworkConfig> = {}): Promise<{ kernel: Kernel; base: string }> {
    const port = await freePort();
    const kernel = createKernel(config(port, overrides));
    kernels.push(kernel);
    await kernel.start();
    return { kernel, base: `http://127.0.0.1:${port}` };
}

afterEach(async () => {
    await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
    vi.restoreAllMocks();
});

/** Le logger et le gestionnaire d'erreurs écrivent dans la console : on les fait taire. */
function quiet(): void {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
}

describe("createKernel : les 4 étapes", () => {
    it("1. valide la config d'abord : une config fausse lève ConfigError", () => {
        const bad = config(3000, { auth: { jwtSecret: "", jwtTtlSeconds: 3600, bcryptCost: 12 } });

        expect(() => createKernel(bad)).toThrow(ConfigError);
    });

    it("1. s'arrête avant les routes : après une config fausse, le registre n'est pas figé", () => {
        const bad = config(3000, { auth: { jwtSecret: "", jwtTtlSeconds: 3600, bcryptCost: 12 } });

        expect(() => createKernel(bad)).toThrow(ConfigError);
        // Si l'étape 3 avait eu lieu, déclarer une route lèverait RouteError.
        expect(() => Route.get("/apres", () => json({}))).not.toThrow();
    });

    it("3. fige les routes : on ne peut plus en déclarer après createKernel", () => {
        kernels.push(createKernel(config(3000)));

        expect(() => Route.get("/trop-tard", () => json({}))).toThrow(RouteError);
    });

    it("3 et 4. sert une route déclarée avant, avec la version par défaut", async () => {
        quiet();
        Route.get("/status", () => json({ status: "ok" }));
        const { base } = await boot();

        const response = await fetch(`${base}/v1/status`);

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: "ok" });
    });
});

describe("le traitement d'une requête", () => {
    it("passe le corps JSON au contrôleur dans ctx.body", async () => {
        quiet();
        Route.post("/echo", (ctx) => json({ received: ctx.body }));
        const { base } = await boot();

        const response = await fetch(`${base}/v1/echo`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "Lisbonne" }),
        });

        expect(await response.json()).toEqual({ received: { title: "Lisbonne" } });
    });

    it("répond 400 à un JSON invalide, sans appeler le contrôleur", async () => {
        quiet();
        let called = false;
        Route.post("/echo", () => {
            called = true;
            return json({});
        });
        const { base } = await boot();

        const response = await fetch(`${base}/v1/echo`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{title:",
        });

        expect(response.status).toBe(400);
        expect(called).toBe(false);
    });

    it("répond 404 au format d'erreur unique, avec les en-têtes de sécurité", async () => {
        quiet();
        const { base } = await boot();

        const response = await fetch(`${base}/v1/inconnue`);

        expect(response.status).toBe(404);
        expect(response.headers.get("x-frame-options")).toBe("DENY");
        expect(await response.json()).toEqual({ error: { code: "NOT_FOUND", message: "Route not found", details: [] } });
    });

    it("écrit une ligne de journal par requête", async () => {
        quiet();
        Route.get("/status", () => json({}));
        const { base } = await boot();

        await fetch(`${base}/v1/status`);

        expect(console.log).toHaveBeenCalledTimes(1);
    });

    it("en développement, une erreur interne montre ses détails", async () => {
        quiet();
        Route.get("/panne", () => {
            throw new Error("panne");
        });
        const { base } = await boot({ env: "development" });

        const body = await (await fetch(`${base}/v1/panne`)).json();

        expect(body.error.debug.message).toBe("panne");
    });

    it("en production, une erreur interne reste générique", async () => {
        quiet();
        Route.get("/panne", () => {
            throw new Error("panne");
        });
        const { base } = await boot({ env: "production" });

        const response = await fetch(`${base}/v1/panne`);
        const body = await response.json();

        expect(response.status).toBe(500);
        expect(body.error.debug).toBeUndefined();
    });
});

describe("KRN-02 : le trajet complet d'une requête", () => {
    it("contexte, route, middlewares de route, contrôleur, réponse : dans cet ordre", async () => {
        quiet();
        const steps: string[] = [];
        const mark =
            (label: string): Middleware =>
                async (_ctx, next) => {
                    steps.push(`${label} avant`);
                    const response = await next();
                    steps.push(`${label} après`);
                    return response;
                };
        Route.get("/journeys/{id}", (ctx) => {
            steps.push("contrôleur");
            return json({ id: ctx.params["id"], route: ctx.route?.path });
        }).middleware(mark("route"));
        const { kernel, base } = await boot();
        kernel.use(mark("global"));

        const response = await fetch(`${base}/v1/journeys/42`);

        expect(await response.json()).toEqual({ id: "42", route: "/v1/journeys/{id}" });
        expect(steps).toEqual(["global avant", "route avant", "contrôleur", "route après", "global après"]);
    });

    it("répond 405 avec l'en-tête Allow quand la méthode ne correspond pas", async () => {
        quiet();
        Route.get("/status", () => json({}));
        const { base } = await boot();

        const response = await fetch(`${base}/v1/status`, { method: "DELETE" });

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
    });

    it("transforme en 500 une réponse impossible à envoyer", async () => {
        quiet();
        // Un retour à la ligne dans un en-tête : Node refuse de l'écrire.
        Route.get("/casse", () => ({ status: 200, headers: { "x-bad": "a\nb" }, body: null }));
        const { base } = await boot();

        const response = await fetch(`${base}/v1/casse`);

        expect(response.status).toBe(500);
    });
});

describe("VAL-07 dans le kernel : le schéma de la route est appliqué", () => {
    /** POST /journeys avec un schéma ; `calls` compte les passages dans le contrôleur. */
    function declareJourneys(): { calls: unknown[] } {
        const calls: unknown[] = [];
        Route.post(
            "/journeys",
            ({ body }) => {
                calls.push(body);
                return json(body);
            },
            { body: v.object({ title: v.string({ min: 1 }) }) },
        );
        return { calls };
    }

    function postJson(base: string, body: unknown): Promise<Response> {
        return fetch(`${base}/v1/journeys`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    }

    it("répond 422 détaillée à un corps invalide, sans appeler le contrôleur", async () => {
        quiet();
        const { calls } = declareJourneys();
        const { base } = await boot();

        const response = await postJson(base, { title: "" });

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ error: { details: [{ field: "title" }] } });
        expect(calls).toEqual([]);
    });

    it("donne au contrôleur le corps nettoyé : une clé non déclarée disparaît", async () => {
        quiet();
        const { calls } = declareJourneys();
        const { base } = await boot();

        const response = await postJson(base, { title: "Rome", authorId: 99 });

        expect(response.status).toBe(200);
        expect(calls).toEqual([{ title: "Rome" }]);
    });

    it("le 422 passe quand même par les middlewares globaux (en-têtes de sécurité)", async () => {
        quiet();
        declareJourneys();
        const { base } = await boot();

        const response = await postJson(base, {});

        expect(response.status).toBe(422);
        expect(response.headers.get("x-frame-options")).toBe("DENY");
    });
});

describe("ctx.db : la base ouverte par le kernel, donnée au contrôleur", () => {
    it("le contrôleur joint la vraie base avec ctx.db", async () => {
        quiet();
        Route.get("/ping", async ({ db }) => {
            await ping(db);
            return json({ connected: true });
        });
        const { base } = await boot();

        const response = await fetch(`${base}/v1/ping`);

        expect(await response.json()).toEqual({ connected: true });
    });

    it("toutes les requêtes reçoivent la même connexion (un seul pool)", async () => {
        quiet();
        const seen = new Set<unknown>();
        Route.get("/same", ({ db }) => {
            seen.add(db);
            return json({});
        });
        const { base } = await boot();

        await fetch(`${base}/v1/same`);
        await fetch(`${base}/v1/same`);

        expect(seen.size).toBe(1);
        expect(seen.has(undefined)).toBe(false);
    });
});

describe("server.trustProxy : l'IP du client derrière le reverse proxy", () => {
    it("sans trustProxy, ignore X-Forwarded-For et garde l'IP de la connexion", async () => {
        Route.get("/ip", ({ ip }) => json({ ip }));
        const { base } = await boot();

        const response = await fetch(`${base}/v1/ip`, { headers: { "x-forwarded-for": "203.0.113.7" } });

        expect(await response.json()).toEqual({ ip: "127.0.0.1" });
    });

    it("avec trustProxy, lit l'adresse ajoutée par le proxy, pas celle inventée par le client", async () => {
        Route.get("/ip", ({ ip }) => json({ ip }));
        const port = await freePort();
        const kernel = createKernel(
            config(port, { server: { host: "127.0.0.1", port, bodyLimitBytes: 100, trustProxy: true } }),
        );
        kernels.push(kernel);
        await kernel.start();

        const response = await fetch(`http://127.0.0.1:${port}/v1/ip`, {
            headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.7" },
        });

        expect(await response.json()).toEqual({ ip: "203.0.113.7" });
    });
});

describe("kernel.use", () => {
    it("ajoute un middleware global, exécuté pour toutes les requêtes", async () => {
        quiet();
        Route.get("/status", () => json({}));
        const { kernel, base } = await boot();

        const seen: string[] = [];
        kernel.use(async (ctx, next) => {
            seen.push(String(ctx.req.url));
            const response = await next();
            return { ...response, headers: { ...response.headers, "x-global": "oui" } };
        });

        expect((await fetch(`${base}/v1/status`)).headers.get("x-global")).toBe("oui");
        // Global : il tourne aussi quand aucune route ne correspond.
        await fetch(`${base}/v1/inconnue`);
        expect(seen).toEqual(["/v1/status", "/v1/inconnue"]);
    });
});

describe("start et stop", () => {
    it("start échoue si le port est déjà pris", async () => {
        quiet();
        const { base } = await boot();
        const port = Number(new URL(base).port);
        const second = createKernel(config(port));
        kernels.push(second);

        await expect(second.start()).rejects.toThrow();
    });

    it("stop ferme le serveur : il ne répond plus", async () => {
        quiet();
        Route.get("/status", () => json({}));
        const { kernel, base } = await boot();

        await kernel.stop();

        await expect(fetch(`${base}/v1/status`)).rejects.toThrow();
    });

    it("stop fonctionne même si start n'a jamais été appelé", async () => {
        const kernel = createKernel(config(3000));

        await expect(kernel.stop()).resolves.toBeUndefined();
    });
});

describe("KRN-03 : arrêt propre sur SIGTERM et SIGINT", () => {
    it.each(["SIGTERM", "SIGINT"] as const)("%s arrête le serveur", async (signal) => {
        quiet();
        Route.get("/status", () => json({}));
        const { base } = await boot();

        // emit() déclenche les écouteurs sans vraiment tuer le processus de test.
        process.emit(signal);

        await vi.waitFor(async () => {
            await expect(fetch(`${base}/v1/status`)).rejects.toThrow();
        });
    });

    it("laisse finir la requête en cours avant de fermer", async () => {
        quiet();
        let entered: () => void = () => {};
        const inController = new Promise<void>((resolve) => {
            entered = resolve;
        });
        let release: () => void = () => {};
        const released = new Promise<void>((resolve) => {
            release = resolve;
        });
        Route.get("/lent", async () => {
            entered();
            await released;
            return json({ fini: true });
        });
        const { base } = await boot();

        const pending = fetch(`${base}/v1/lent`);
        await inController;
        // L'arrêt commence pendant que le contrôleur travaille encore.
        process.emit("SIGTERM");
        release();

        const response = await pending;
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ fini: true });
    });

    it("n'écoute les signaux que pendant que le serveur tourne", async () => {
        quiet();
        const before = process.listenerCount("SIGTERM");
        const { kernel } = await boot();

        expect(process.listenerCount("SIGTERM")).toBe(before + 1);
        await kernel.stop();
        expect(process.listenerCount("SIGTERM")).toBe(before);
    });
});

describe("BON-01 : flux Server-Sent Events servis par le kernel", () => {
    it("envoie les en-têtes et les événements au client, au fil de l'eau", async () => {
        quiet();
        let push: (n: number) => void = () => {};
        Route.get("/events", () =>
            sse((channel) => {
                push = (n) => channel.send({ event: "tick", data: { n } });
            }),
        );
        const { base } = await boot();

        const controller = new AbortController();
        const response = await fetch(`${base}/v1/events`, { signal: controller.signal });
        expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
        const reader = response.body?.getReader();
        if (reader === undefined) throw new Error("pas de corps");
        const decoder = new TextDecoder();
        let received = decoder.decode((await reader.read()).value);

        push(1);
        while (!received.includes("data: {\"n\":1}")) {
            received += decoder.decode((await reader.read()).value);
        }

        expect(received).toBe(': connected\n\nevent: tick\ndata: {"n":1}\n\n');
        controller.abort();
    });

    it("quand le client ferme la connexion, le nettoyage du contrôleur est appelé", async () => {
        quiet();
        const cleanup = vi.fn();
        Route.get("/events", () => sse(() => cleanup));
        const { base } = await boot();

        const controller = new AbortController();
        const response = await fetch(`${base}/v1/events`, { signal: controller.signal });
        await response.body?.getReader().read();
        controller.abort();

        await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
    });

    it("stop() ferme les flux encore ouverts au lieu de les attendre pour toujours", async () => {
        quiet();
        const cleanup = vi.fn();
        Route.get("/events", () => sse(() => cleanup));
        const { kernel, base } = await boot();
        const response = await fetch(`${base}/v1/events`);
        const reader = response.body?.getReader();
        if (reader === undefined) throw new Error("pas de corps");
        await reader.read();

        await kernel.stop();

        // Le client reçoit la fin de la réponse (done), pas une connexion coupée.
        let done = false;
        while (!done) done = (await reader.read()).done;
        expect(cleanup).toHaveBeenCalledTimes(1);
    });
});
