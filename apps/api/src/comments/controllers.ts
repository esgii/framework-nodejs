import {
  created,
  json,
  noContent,
  NotFoundError,
  sse,
  UnauthorizedError,
  type Context,
  type HttpResponse,
} from "@carnet/framework";
import { journeyRoom, type Activity } from "../activity.js";
import { listCommentsQuery, type CreateCommentBody } from "../schemas.js";
import { readPageQuery } from "../pagination.js";
import { journeyNotFound, readJourneyId, viewerId } from "../journeys/controllers.js";
import { parseId } from "../controllers/ownership.js";
import { isReadable } from "../journeys/queries.js";
import { findCommentOwners, insertComment, listComments, softDeleteComment } from "./queries.js";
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
export function createComment(activity: Activity) {
  return async (ctx: Context<JourneyParams, CreateCommentBody>): Promise<HttpResponse> => {
    const authorId = viewerId(ctx);
    // La route est dans le groupe authentifié : ce cas n'arrive que si on la déplace par erreur.
    if (authorId === null) throw new UnauthorizedError();

    const journeyId = readJourneyId(ctx.params.journeyId);
    if (!(await isReadable(ctx.db, journeyId, authorId))) throw journeyNotFound();

    const comment = toComment(await insertComment(ctx.db, journeyId, authorId, ctx.body.content));
    // BON-01 : le même objet que la réponse, déjà échappé, part aux lecteurs connectés.
    activity.publish(journeyRoom(journeyId), { event: "comment.created", data: comment });
    return created(comment);
  };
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

/** Les paramètres du chemin /journeys/{journeyId}/comments/{commentId}. */
type CommentParams = { journeyId: string; commentId: string };

/**
 * APP-29 : DELETE /journeys/{journeyId}/comments/{commentId} (§ 3.4).
 *
 * Peuvent supprimer : l'auteur du commentaire, et la propriétaire du carnet (elle modère chez elle).
 * Pour toutes les autres personnes, 404 « Comment not found » : la même réponse que pour un commentaire
 * inexistant, déjà supprimé, ou rangé dans un autre carnet. On ne révèle rien (§ 2.9).
 *
 * La suppression est logique : le commentaire reste en base, mais n'apparaît plus nulle part.
 * 204 : succès, rien à renvoyer.
 */
export function deleteComment(activity: Activity) {
  return async (ctx: Context<CommentParams>): Promise<HttpResponse> => {
    const userId = viewerId(ctx);
    if (userId === null) throw new UnauthorizedError();

    const journeyId = readJourneyId(ctx.params.journeyId);
    const commentId = parseId(ctx.params.commentId);
    if (commentId === null) throw commentNotFound();

    const owners = await findCommentOwners(ctx.db, journeyId, commentId);
    const allowed = owners !== null && (owners.author_id === userId || owners.journey_author_id === userId);
    if (!allowed) throw commentNotFound();

    await softDeleteComment(ctx.db, commentId);
    // BON-01 : les lecteurs connectés retirent le commentaire de leur page.
    activity.publish(journeyRoom(journeyId), { event: "comment.deleted", data: { id: commentId } });
    return noContent();
  };
}

function commentNotFound(): NotFoundError {
  return new NotFoundError("Comment not found");
}

/**
 * BON-01 : GET /journeys/{journeyId}/events, le fil d'activité d'un carnet en direct (§ 4.1).
 * Côté navigateur : `new EventSource("/v1/journeys/7/events")`, puis
 * `addEventListener("comment.created", …)`, `"comment.deleted"` et `"step.created"`.
 *
 * 1. mêmes droits que pour lire le carnet : public, ou le sien ; sinon 404 avant d'ouvrir le flux ;
 * 2. sse() ouvre le flux (le framework écrit les en-têtes) et abonne ce lecteur à la salle du carnet ;
 * 3. la fonction renvoyée le désabonne quand il ferme l'onglet : plus rien ne lui est envoyé.
 *
 * Les droits sont vérifiés à l'ouverture : un carnet passé en privé ensuite continue d'être diffusé
 * à ceux qui étaient déjà connectés, jusqu'à leur prochaine reconnexion.
 */
export function streamJourneyActivity(activity: Activity) {
  return async (ctx: Context<JourneyParams>): Promise<HttpResponse> => {
    const journeyId = readJourneyId(ctx.params.journeyId);
    if (!(await isReadable(ctx.db, journeyId, viewerId(ctx)))) throw journeyNotFound();

    return sse((channel) =>
      activity.subscribe(journeyRoom(journeyId), (event) => channel.send(event)),
    );
  };
}
