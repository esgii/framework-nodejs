import type { HttpResponse, Next } from "../types.js";

export type Layer<C> = (ctx: C, next: Next) => Promise<HttpResponse>;

export type Handler<C> = (ctx: C) => HttpResponse | Promise<HttpResponse>;

/**
 * Erreur levée quand un middleware appelle next() plusieurs fois.
 * Utilisée par : compose (middleware/compose.ts).
 */
export class MiddlewareError extends Error {
  override name = "MiddlewareError";
}

/**
 * Assemble les middlewares et le contrôleur en une seule fonction « en oignon ».
 * Utilisée par : respond, handleUpgrade (core/kernel.ts).
 */
export function compose<C>(
  middlewares: readonly Layer<C>[],
  handler: Handler<C>,
): (ctx: C) => Promise<HttpResponse> {
  const chain = [...middlewares];

  return (ctx) => {
    let lastIndex = -1;

    const dispatch = async (index: number): Promise<HttpResponse> => {
      if (index <= lastIndex) {
        throw new MiddlewareError(
          "next() a été appelé plusieurs fois dans le même middleware",
        );
      }
      lastIndex = index;

      const middleware = chain[index];
      if (middleware === undefined) return handler(ctx);
      return middleware(ctx, () => dispatch(index + 1));
    };

    return dispatch(0);
  };
}
