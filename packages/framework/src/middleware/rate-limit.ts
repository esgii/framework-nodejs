import type { Middleware } from "../types.ts";
import { json } from "../http/response.ts";
import { TooManyRequestsError } from "../http/errors.ts";

export interface RateLimitOptions {
  max: number;
  windowMs: number;
}

/**
 * Crée la limitation de débit par IP : un middleware (429 au-delà de max requêtes par fenêtre) et une fonction d'arrêt.
 * Utilisée par : createApp (apps/api/src/app.ts).
 */
export function createRateLimit(options: RateLimitOptions) {
  const hits = new Map<string, number[]>();
  const timers = new Set<NodeJS.Timeout>();

  const middleware: Middleware = async (ctx, next) => {
    let list = hits.get(ctx.ip);
    if (list === undefined) {
      list = [];
      hits.set(ctx.ip, list);
    }

    if (list.length >= options.max) {
      const oldest = list[0] ?? Date.now();
      const waitMs = oldest + options.windowMs - Date.now();
      const retryAfter = Math.max(1, Math.ceil(waitMs / 1000));
      throw new TooManyRequestsError(retryAfter);
    }
    list.push(Date.now());
    const timer = setTimeout(() => {
      timers.delete(timer);
      list.shift();
      if (list.length === 0) {
        hits.delete(ctx.ip);
      }
    }, options.windowMs);
    timer.unref();
    timers.add(timer);

    return next();
  };

/**
 * Annule les minuteurs et vide les compteurs de la limitation de débit.
 * Utilisée par : App.stop (apps/api/src/app.ts).
 */
  function stop(): void {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
    hits.clear();
  }

  return { middleware, stop };
}
