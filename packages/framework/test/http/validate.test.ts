// VAL-07 : la validation passe avant le contrôleur.
// Le contrôleur ne reçoit jamais un corps invalide : soit il reçoit la valeur
// nettoyée par le schéma, soit la requête s'arrête sur une 422.
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, expectTypeOf, it } from "vitest";
import { buildContext } from "../../src/http/context.ts";
import { UnprocessableError } from "../../src/http/errors.ts";
import { created, json } from "../../src/http/response.ts";
import { validateAndRun } from "../../src/http/validate.ts";
import { compose } from "../../src/middleware/compose.ts";
import { Route } from "../../src/router/route.ts";
import type { Context, Controller, Middleware } from "../../src/types.ts";
import { v } from "../../src/validation/index.ts";

const createJourney = v.object({
  title: v.string({ min: 1 }),
  visibility: v.enum(["public", "private"]),
});

/** Un contexte de test avec le corps donné, comme si le client l'avait envoyé. */
function ctxWithBody(body: unknown): Context {
  return buildContext(new IncomingMessage(new Socket()), null, {}, false, body);
}

/** Un contrôleur qui renvoie simplement le corps qu'il a reçu. */
const echo: Controller = ({ body }) => json(body);

describe("VAL-07 · validateAndRun", () => {
  it("donne au contrôleur la valeur nettoyée (clés inconnues retirées)", async () => {
    const run = validateAndRun({ body: createJourney }, echo);

    const res = await run(
      ctxWithBody({ title: "Rome", visibility: "public", authorId: "pirate" }),
    );

    expect(res.body).toEqual({ title: "Rome", visibility: "public" });
  });

  it("refuse un corps invalide avec une 422 détaillée champ par champ", async () => {
    const run = validateAndRun({ body: createJourney }, echo);

    const promise = run(ctxWithBody({ title: "", visibility: "secret" }));

    await expect(promise).rejects.toBeInstanceOf(UnprocessableError);
    await expect(promise).rejects.toMatchObject({
      status: 422,
      details: [
        expect.objectContaining({ field: "title" }),
        expect.objectContaining({ field: "visibility" }),
      ],
    });
  });

  it("n'appelle jamais le contrôleur quand le corps est invalide", async () => {
    let called = false;
    const spy: Controller = () => {
      called = true;
      return json(null);
    };

    await expect(validateAndRun({ body: createJourney }, spy)(ctxWithBody(undefined))).rejects.toThrow();
    expect(called).toBe(false);
  });

  it("laisse le corps tel quel quand la route n'a pas de schéma", async () => {
    const run = validateAndRun({}, echo);

    const res = await run(ctxWithBody({ anything: 1 }));

    expect(res.body).toEqual({ anything: 1 });
  });

  it("ne modifie pas le contexte d'origine", async () => {
    const ctx = ctxWithBody({ title: "Rome", visibility: "public", extra: true });

    await validateAndRun({ body: createJourney }, echo)(ctx);

    expect(ctx.body).toEqual({ title: "Rome", visibility: "public", extra: true });
  });

  it("garde l'utilisateur posé par un middleware avant la validation", async () => {
    const auth: Middleware = async (ctx, next) => {
      ctx.user = { id: "7", role: "user" };
      return next();
    };
    const whoAmI: Controller = ({ user }) => json(user);
    const run = compose([auth], validateAndRun({ body: createJourney }, whoAmI));

    const res = await run(ctxWithBody({ title: "Rome", visibility: "private" }));

    expect(res.body).toEqual({ id: "7", role: "user" });
  });

  it("laisse un middleware répondre avant la validation (401 plutôt que 422)", async () => {
    const deny: Middleware = async () => json({ error: "unauthenticated" }, 401);
    const run = compose([deny], validateAndRun({ body: createJourney }, echo));

    const res = await run(ctxWithBody("pas un objet"));

    expect(res.status).toBe(401);
  });
});

describe("VAL-07 · le type du schéma devient le type du contrôleur", () => {
  it("type body d'après le schéma de la route", () => {
    Route.post(
      "/journeys",
      ({ body }) => {
        expectTypeOf(body).toEqualTypeOf<{
          title: string;
          visibility: "public" | "private";
        }>();
        return created(body);
      },
      { body: createJourney },
    );
  });

  it("refuse à la compilation un contrôleur qui attend un autre corps", () => {
    const wrong: Controller<Record<string, string>, { price: number }> = ({ body }) =>
      json(body.price);

    // @ts-expect-error le schéma produit { title, visibility }, pas { price }
    Route.post("/journeys", wrong, { body: createJourney });
  });

  it("garde le typage des paramètres d'un contrôleur annoté", () => {
    const show: Controller<{ id: string }> = ({ params }) => json(params.id);

    Route.get("/journeys/{id}", show);
  });
});
