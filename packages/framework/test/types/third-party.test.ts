/**
 * QA-04 : les types du framework sont utilisables par un tiers (§ 2.11 et § 5.1).
 *
 * Ce fichier joue le rôle d'une autre app qui découvrirait le framework :
 * - il n'importe QUE l'API publique (index.ts), comme apps/api avec "@carnet/framework" ;
 * - il n'écrit aucun cast (as), aucun any, aucun « ! », aucune directive @ts-… ;
 * - les expectTypeOf sont vérifiés par `npm run typecheck` : un type qui se dégrade
 *   (devient unknown, any ou Record<string, unknown>) fait échouer la CI, pas seulement le test.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  created,
  from,
  HttpError,
  json,
  NotFoundError,
  Route,
  v,
  type AuthUser,
  type Context,
  type Controller,
  type DbHandle,
  type HttpResponse,
  type Infer,
  type Middleware,
  type Page,
} from "../../src/index.ts";
import { getRoutes } from "../../src/router/registry.ts";

/** Le schéma d'une ressource d'une autre app : des articles de blog. */
const article = v.object({
  title: v.string({ min: 1 }),
  tags: v.array(v.string()).default([]),
  status: v.enum(["draft", "published"]),
});
type Article = Infer<typeof article>;

describe("QA-04 : un tiers utilise les types du framework sans conversion forcée", () => {
  it("Infer donne le type exact du schéma, sans l'écrire une deuxième fois", () => {
    expectTypeOf<Article>().toEqualTypeOf<{
      title: string;
      tags: string[];
      status: "draft" | "published";
    }>();
  });

  it("le corps validé arrive typé dans le contrôleur, sans annotation", () => {
    Route.post(
      "/articles",
      ({ body }) => {
        // La sortie du validateur est l'entrée du contrôleur (§ 2.6).
        expectTypeOf(body).toEqualTypeOf<Article>();
        return created(body);
      },
      { body: article },
    );

    expect(getRoutes().map((route) => route.method)).toEqual(["POST"]);
  });

  it("un contrôleur annoté reçoit ses paramètres de chemin typés", () => {
    const show: Controller<{ articleId: string }> = ({ params }) => {
      expectTypeOf(params.articleId).toEqualTypeOf<string>();
      return json({ id: params.articleId });
    };

    Route.get("/articles/{articleId}", show).name("articles.show");

    expect(getRoutes()[0]?.name).toBe("articles.show");
  });

  it("un middleware écrit par le tiers se branche sur un groupe et voit le contexte typé", () => {
    const timing: Middleware = async (ctx, next) => {
      expectTypeOf(ctx.user).toEqualTypeOf<AuthUser | null>();
      expectTypeOf(ctx.query).toEqualTypeOf<URLSearchParams>();
      const response = await next();
      return { ...response, headers: { ...response.headers, "x-timing": "1" } };
    };

    Route.group({ prefix: "/admin", middleware: [timing] }, () => {
      Route.get("/stats", () => json({ ok: true }));
    });

    expect(getRoutes()[0]?.middlewares).toEqual([timing]);
  });

  it("le Query Builder renvoie des objets typés par le schéma : first, all et paginate", () => {
    // Fonctions jamais appelées ici : seul leur type est vérifié (par le typecheck).
    const one = (db: DbHandle) => from("articles").where("id", "=", 1).first(db, article);
    const many = (db: DbHandle) => from("articles").all(db, article);
    const page = (db: DbHandle) => from("articles").paginate(db, { size: 10, offset: 0 }, article);

    expectTypeOf(one).returns.toEqualTypeOf<Promise<Article | null>>();
    expectTypeOf(many).returns.toEqualTypeOf<Promise<Article[]>>();
    expectTypeOf(page).returns.toEqualTypeOf<Promise<Page<Article>>>();
  });

  it("une erreur attrapée est unknown, et instanceof suffit à retrouver son type", () => {
    const run = (): HttpResponse => {
      throw new NotFoundError("Article not found");
    };

    let status = 0;
    try {
      run();
    } catch (error: unknown) {
      if (error instanceof HttpError) {
        expectTypeOf(error.status).toEqualTypeOf<number>();
        status = error.status;
      }
    }

    expect(status).toBe(404);
  });

  it("un contrôleur générique s'écrit avec Context, sans type large", () => {
    const echo = (ctx: Context<{ id: string }, Article>): HttpResponse =>
      json({ id: ctx.params.id, title: ctx.body.title });

    expectTypeOf(echo).parameter(0).toHaveProperty("body").toEqualTypeOf<Article>();
  });
});
