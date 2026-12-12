import { from, insert, update, v, type DbHandle, type Page } from "@carnet/framework";
import type { ListCommentsQuery } from "../schemas.js";
import { COMMENT_COLUMNS, commentRow, type CommentRow } from "../queries/journeys.js";

/**
 * Construit la requête des commentaires visibles (non supprimés) avec leur auteur.
 * Utilisée par : insertComment, listComments (comments/queries.ts).
 */
function commentQuery() {
  return from("visible_comments", "c")
    .select(...COMMENT_COLUMNS)
    .join("users", "cu", "cu.id", "c.author_id");
}

/** Utilisée par : createComment (comments/controllers.ts). */
export async function insertComment(
  db: DbHandle,
  journeyId: number,
  authorId: number,
  content: string,
): Promise<CommentRow> {
  const { rows } = await insert("comments", {
    journey_id: journeyId,
    author_id: authorId,
    content,
  })
    .returning("id")
    .run(db);
  const id = Number(rows[0]?.["id"]);

  const comment = await commentQuery().where("c.id", "=", id).first(db, commentRow);
  if (comment === null) throw new Error("The comment just created cannot be read back");
  return comment;
}

export type CommentPage = Page<CommentRow>;

/** Utilisée par : listJourneyComments (comments/controllers.ts). */
export function listComments(
  db: DbHandle,
  journeyId: number,
  page: ListCommentsQuery,
): Promise<CommentPage> {
  return commentQuery()
    .where("c.journey_id", "=", journeyId)
    .orderBy("c.created_at", "asc")
    .orderBy("c.id", "asc")
    .paginate(db, page, commentRow);
}

const commentOwners = v.object({
  author_id: v.number({ int: true }),
  journey_author_id: v.number({ int: true }),
});

/**
 * Renvoie l'auteur du commentaire et le propriétaire du carnet, ou null si le commentaire n'est pas visible dans ce carnet.
 * Utilisée par : deleteComment (comments/controllers.ts).
 */
export function findCommentOwners(
  db: DbHandle,
  journeyId: number,
  commentId: number,
) {
  return from("visible_comments", "c")
    .select("c.author_id")
    .select(["j.author_id", "journey_author_id"])
    .join("journeys", "j", "j.id", "c.journey_id")
    .where("c.id", "=", commentId)
    .where("c.journey_id", "=", journeyId)
    .first(db, commentOwners);
}

/** Utilisée par : deleteComment (comments/controllers.ts). */
export async function softDeleteComment(db: DbHandle, commentId: number): Promise<void> {
  await update("comments")
    .set({ deleted_at: new Date() })
    .where("id", "=", commentId)
    .whereNull("deleted_at")
    .run(db);
}
