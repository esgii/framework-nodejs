import { created, json, UnauthorizedError, type Context, type HttpResponse } from "@carnet/framework";
import { listCommentsQuery, type CreateCommentBody } from "../schemas.js";
import { readPageQuery } from "../pagination.js";
import { journeyNotFound, readJourneyId, viewerId } from "../journeys/controllers.js";
import { isReadable } from "../journeys/queries.js";
import { insertComment, listComments } from "./queries.js";
import { toComment } from "./present.js";

/** Les paramètres du chemin /journeys/{journeyId}/comments. */
type JourneyParams = { journeyId: string };

/**
 * APP-27 : POST /journeys/{journeyId}/comments, corps JSON { content } (§ 3.2).
 * Le corps est validé et nettoyé par le kernel avec createCommentBody (422 sinon) avant d'arriver ici.
 *
 * 1. il faut un jeton : l'auteur du commentaire vient du jeton, jamais du corps (§ 3.4) ;
 * 2. le carnet doit être lisible par cette personne : public, ou le sien. Sinon 404, la même
 *    réponse que pour un carnet qui n'existe pas (on ne révèle pas qu'un carnet privé existe) ;
 * 3. on enregistre le texte brut, et on le renvoie échappé (toComment), avec un 201.
 */
export async function createComment(
  ctx: Context<JourneyParams, CreateCommentBody>,
): Promise<HttpResponse> {
  const authorId = viewerId(ctx);
  // La route est dans le groupe authentifié : ce cas n'arrive que si on la déplace par erreur.
  if (authorId === null) throw new UnauthorizedError();

  const journeyId = readJourneyId(ctx.params.journeyId);
  if (!(await isReadable(ctx.db, journeyId, authorId))) throw journeyNotFound();

  const comment = await insertComment(ctx.db, journeyId, authorId, ctx.body.content);
  return created(toComment(comment));
}

/**
 * APP-28 : GET /journeys/{journeyId}/comments?size=20&offset=0 (§ 3.2).
 * Sans jeton, on lit les commentaires d'un carnet public ; avec un jeton, aussi ceux de ses carnets privés.
 *
 * 1. le carnet doit être lisible, sinon 404 (même règle que pour commenter, APP-27) ;
 * 2. la query est validée (422) et la taille ramenée à 50 au maximum, pas refusée (APP-42, § 3.4) ;
 * 3. une page du plus ancien au plus récent, avec le total pour que le client affiche la pagination.
 */
export async function listJourneyComments(
  ctx: Context<JourneyParams>,
): Promise<HttpResponse> {
  const journeyId = readJourneyId(ctx.params.journeyId);
  if (!(await isReadable(ctx.db, journeyId, viewerId(ctx)))) throw journeyNotFound();

  const page = readPageQuery(listCommentsQuery, ctx.query);
  const result = await listComments(ctx.db, journeyId, page);
  return json({ ...result, items: result.items.map(toComment) });
}
