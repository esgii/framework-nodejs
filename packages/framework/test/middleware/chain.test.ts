import { IncomingMessage, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withErrorHandling } from "../../src/core/pipeline.js";
import { buildContext } from "../../src/http/context.js";
import { toErrorResponse } from "../../src/http/error-handler.js";
import { json } from "../../src/http/response.js";
import { compose } from "../../src/middleware/compose.js";
import { compression } from "../../src/middleware/compression.js";
import { cors } from "../../src/middleware/cors.js";
import { logger } from "../../src/middleware/logger.js";
import { createRateLimit } from "../../src/middleware/rate-limit.js";
import { securityHeaders } from "../../src/middleware/security-headers.js";
import type { Context, HttpResponse } from "../../src/types.js";

const SITE = "https://carnet.example.com";

/** Le vrai gestionnaire d'erreurs, en production, sans écrire de logs. */
const onError = (error: unknown): HttpResponse =>
  toErrorResponse(error, "production", () => {});

// un corps assez gros pour être compressé
const bigBody = {
  items: Array.from({ length: 200 }, (_, i) => ({
    id: i,
    title: `Carnet ${i}`,
  })),
};

// une requête GET /journeys depuis toujours la même IP
function request(method: string, headers: IncomingHttpHeaders = {}): Context {
  const req = new IncomingMessage(new Socket());
  req.method = method;
  req.url = "/journeys";
  req.headers = { "x-forwarded-for": "203.0.113.7", ...headers };
  return buildContext(req, null, {}, true);
}

// un navigateur du site autorisé, qui accepte gzip
const browser = { origin: SITE, "accept-encoding": "gzip" };

describe("MWO-07 · middlewares fournis, branchés ensemble", () => {
  let limiter = createRateLimit({ max: 2, windowMs: 10_000 });
  let run: (ctx: Context) => Promise<HttpResponse>;
  const controller = vi.fn(async () => json(bigBody));

  beforeEach(() => {
    vi.useFakeTimers();
    // console.log muet : on lira ce que le logger a écrit
    vi.spyOn(console, "log").mockImplementation(() => {});
    controller.mockClear();
    limiter = createRateLimit({ max: 2, windowMs: 10_000 });

    // même ordre que dans l'app : du plus externe au plus interne
    run = withErrorHandling(
      compose(
        [
          logger(),
          securityHeaders({ "X-Frame-Options": "DENY" }, onError),
          cors({ enabled: true, origins: [SITE] }, onError),
          compression(),
          limiter.middleware,
        ],
        controller,
      ),
      onError,
    );
  });

  afterEach(() => {
    limiter.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("une requête normale reçoit tous les en-têtes et un corps compressé", async () => {
    const res = await run(request("GET", browser));

    expect(res.status).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers["vary"]).toBe("Accept-Encoding");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["access-control-allow-origin"]).toBe(SITE);
    if (!Buffer.isBuffer(res.body)) {
      throw new Error("le corps devrait être compressé");
    }
    expect(JSON.parse(gunzipSync(res.body).toString())).toEqual(bigBody);
  });

  it("rafale : 429 au format unique avec tous les en-têtes, puis retour à la normale", async () => {
    await run(request("GET", browser));
    await run(request("GET", browser));

    const refused = await run(request("GET", browser));

    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({
      error: {
        code: "TOO_MANY_REQUESTS",
        message: "Too many requests",
        details: [],
      },
    });
    expect(refused.headers["retry-after"]).toBe("10");
    // la réponse d'erreur reçoit quand même les en-têtes de sécurité et CORS
    expect(refused.headers["x-frame-options"]).toBe("DENY");
    expect(refused.headers["access-control-allow-origin"]).toBe(SITE);
    // le contrôleur n'a pas été appelé pour la requête refusée
    expect(controller).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(10_000);

    expect((await run(request("GET", browser))).status).toBe(200);
    expect(controller).toHaveBeenCalledTimes(3);
  });

  it("le logger écrit une ligne par requête, 429 compris", async () => {
    await run(request("GET", browser));
    await run(request("GET", browser));
    await run(request("GET", browser));

    expect(console.log).toHaveBeenCalledTimes(3);
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringMatching(/ 203\.0\.113\.7 \/journeys - 429 -$/),
    );
  });

  it("pré-vérification OPTIONS : 204, sans consommer le quota", async () => {
    const preflight = await run(request("OPTIONS", { origin: SITE }));
    await run(request("OPTIONS", { origin: SITE }));

    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-methods"]).toContain("GET");
    expect(preflight.headers["x-frame-options"]).toBe("DENY");
    // CORS a répondu avant le rate limit : les deux GET passent encore
    expect((await run(request("GET", browser))).status).toBe(200);
    expect((await run(request("GET", browser))).status).toBe(200);
  });

  it("origine refusée : 403 au format unique, sans appeler le contrôleur ni consommer le quota", async () => {
    const res = await run(request("GET", { origin: "https://pirate.example" }));

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: {
        code: "FORBIDDEN",
        message: "Origin not allowed: https://pirate.example",
        details: [],
      },
    });
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(controller).not.toHaveBeenCalled();
    expect((await run(request("GET", browser))).status).toBe(200);
    expect((await run(request("GET", browser))).status).toBe(200);
  });

  it("un client sans gzip reçoit la réponse non compressée, avec Vary", async () => {
    const res = await run(request("GET", { origin: SITE }));

    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["vary"]).toBe("Accept-Encoding");
    expect(res.body).toEqual(bigBody);
  });

  it("une petite réponse n'est pas compressée", async () => {
    controller.mockImplementationOnce(async () => json({ ok: true }));

    const res = await run(request("GET", browser));

    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body).toEqual({ ok: true });
  });
});
