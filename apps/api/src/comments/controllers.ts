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
import { journeyNotFound, viewerId } from "../controllers/journeys.js";
import { parseId } from "../controllers/ids.js";
import { isReadable } from "../queries/journeys.js";
import { findCommentOwners, insertComment, listComments, softDeleteComment } from "./queries.js";
import { toComment } from "./present.js";

type JourneyParams = { journeyId: string };

/** Utilisée par : la route POST /journeys/{journeyId}/comments (routes.ts). */
export function createComment(activity: Activity) {
  return async (ctx: Context<JourneyParams, CreateCommentBody>): Promise<HttpResponse> => {
    const authorId = viewerId(ctx);
    if (authorId === null) throw new UnauthorizedError();

    const journeyId = parseId(ctx.params.journeyId);
    if (journeyId === null) throw journeyNotFound();
    if (!(await isReadable(ctx.db, journeyId, authorId))) throw journeyNotFound();

    const comment = toComment(await insertComment(ctx.db, journeyId, authorId, ctx.body.content));
    activity.publish(journeyRoom(journeyId), { event: "comment.created", data: comment });
    return created(comment);
  };
}

/** Utilisée par : la route GET /journeys/{journeyId}/comments (routes.ts). */
export async function listJourneyComments(
  ctx: Context<JourneyParams>,
): Promise<HttpResponse> {
  const journeyId = parseId(ctx.params.journeyId);
  if (journeyId === null) throw journeyNotFound();
  if (!(await isReadable(ctx.db, journeyId, viewerId(ctx)))) throw journeyNotFound();

  const page = readPageQuery(listCommentsQuery, ctx.query);
  const result = await listComments(ctx.db, journeyId, page);
  return json({ ...result, items: result.items.map(toComment) });
}

type CommentParams = { journeyId: string; commentId: string };

/** Utilisée par : la route DELETE /journeys/{journeyId}/comments/{commentId} (routes.ts). */
export function deleteComment(activity: Activity) {
  return async (ctx: Context<CommentParams>): Promise<HttpResponse> => {
    const userId = viewerId(ctx);
    if (userId === null) throw new UnauthorizedError();

    const journeyId = parseId(ctx.params.journeyId);
    if (journeyId === null) throw journeyNotFound();
    const commentId = parseId(ctx.params.commentId);
    if (commentId === null) throw commentNotFound();

    const owners = await findCommentOwners(ctx.db, journeyId, commentId);
    const allowed = owners !== null && (owners.author_id === userId || owners.journey_author_id === userId);
    if (!allowed) throw commentNotFound();

    await softDeleteComment(ctx.db, commentId);
    activity.publish(journeyRoom(journeyId), { event: "comment.deleted", data: { id: commentId } });
    return noContent();
  };
}

/** Utilisée par : deleteComment (comments/controllers.ts). */
function commentNotFound(): NotFoundError {
  return new NotFoundError("Comment not found");
}

/**
 * Ouvre un flux SSE qui envoie en direct au lecteur les nouveaux commentaires et étapes d'un carnet lisible.
 * Utilisée par : la route GET /journeys/{journeyId}/events (routes.ts).
 */
export function streamJourneyActivity(activity: Activity) {
  return async (ctx: Context<JourneyParams>): Promise<HttpResponse> => {
    const journeyId = parseId(ctx.params.journeyId);
    if (journeyId === null) throw journeyNotFound();
    if (!(await isReadable(ctx.db, journeyId, viewerId(ctx)))) throw journeyNotFound();

    return sse((channel) =>
      activity.subscribe(journeyRoom(journeyId), (event) => channel.send(event)),
    );
  };
}
