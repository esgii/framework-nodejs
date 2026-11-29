import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildContext } from "../../src/http/context.js";
import { TooManyRequestsError } from "../../src/http/errors.js";
import { json } from "../../src/http/response.js";
import { createRateLimit } from "../../src/middleware/rate-limit.js";
import type { Context } from "../../src/types.js";

// contexte dont l'IP est choisie par le test (via x-forwarded-for)
function contextFrom(ip: string): Context {
  const req = new IncomingMessage(new Socket());
  req.headers = { "x-forwarded-for": ip };
  return buildContext(req, null, {}, true);
}

// attend un refus 429 et renvoie l'erreur, pour pouvoir lire ses en-têtes
async function tooMany(
  promise: Promise<unknown>,
): Promise<TooManyRequestsError> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TooManyRequestsError);
  if (!(error instanceof TooManyRequestsError)) {
    throw new Error("pas de 429");
  }
  return error;
}

describe("createRateLimit", () => {
  let limiter = createRateLimit({ max: 2, windowMs: 10_000 });
  // le "contrôleur" : on compte combien de fois il est appelé
  const next = vi.fn(async () => json({ ok: true }));

  beforeEach(() => {
    vi.useFakeTimers();
    limiter = createRateLimit({ max: 2, windowMs: 10_000 });
    next.mockClear();
  });

  afterEach(() => {
    // chaque test nettoie ses minuteries : aucun test ne gêne le suivant
    limiter.stop();
    vi.useRealTimers();
  });

  it("laisse passer les requêtes sous la limite", async () => {
    const ctx = contextFrom("1.1.1.1");

    expect((await limiter.middleware(ctx, next)).status).toBe(200);
    expect((await limiter.middleware(ctx, next)).status).toBe(200);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("lève une 429 au format unique au-delà de la limite, sans appeler next", async () => {
    const ctx = contextFrom("1.1.1.1");
    await limiter.middleware(ctx, next);
    await limiter.middleware(ctx, next);

    const error = await tooMany(limiter.middleware(ctx, next));

    expect(error.status).toBe(429);
    expect(error.code).toBe("TOO_MANY_REQUESTS");
    expect(next).toHaveBeenCalledTimes(2);
  });

  it("donne Retry-After en secondes, arrondi vers le haut", async () => {
    const ctx = contextFrom("1.1.1.1");
    await limiter.middleware(ctx, next); // t = 0
    await limiter.middleware(ctx, next); // t = 0

    vi.advanceTimersByTime(4_300); // t = 4,3 s : il reste 5,7 s
    const error = await tooMany(limiter.middleware(ctx, next));

    expect(error.headers["retry-after"]).toBe("6");
  });

  it("accepte de nouveau quand la fenêtre est passée", async () => {
    const ctx = contextFrom("1.1.1.1");
    await limiter.middleware(ctx, next);
    await limiter.middleware(ctx, next);
    await tooMany(limiter.middleware(ctx, next));

    vi.advanceTimersByTime(10_000); // les deux requêtes expirent

    expect((await limiter.middleware(ctx, next)).status).toBe(200);
  });

  it("compte chaque IP séparément", async () => {
    const a = contextFrom("1.1.1.1");
    const b = contextFrom("2.2.2.2");
    await limiter.middleware(a, next);
    await limiter.middleware(a, next);

    await tooMany(limiter.middleware(a, next));
    expect((await limiter.middleware(b, next)).status).toBe(200);
  });

  it("refuse tout avec max = 0 et attend une fenêtre complète", async () => {
    limiter.stop();
    limiter = createRateLimit({ max: 0, windowMs: 10_000 });

    const error = await tooMany(
      limiter.middleware(contextFrom("1.1.1.1"), next),
    );

    expect(error.headers["retry-after"]).toBe("10");
    expect(next).not.toHaveBeenCalled();
  });

  it("stop() annule les minuteries et oublie les IP", async () => {
    const ctx = contextFrom("1.1.1.1");
    await limiter.middleware(ctx, next);
    await limiter.middleware(ctx, next);
    expect(vi.getTimerCount()).toBe(2);

    limiter.stop();

    expect(vi.getTimerCount()).toBe(0);
    expect((await limiter.middleware(ctx, next)).status).toBe(200);
  });
});
