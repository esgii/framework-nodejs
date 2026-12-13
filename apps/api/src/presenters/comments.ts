import { escapeHtml } from "@carnet/framework";
import type { CommentRow } from "../queries/journeys.js";

/**
 * Met un commentaire au format de la réponse, avec son contenu échappé contre le HTML.
 * Utilisée par : createComment, listJourneyComments (controllers/comments.ts), showJourneyV2 (controllers/journeys.ts).
 */
export function toComment(row: CommentRow) {
  return {
    id: row.comment_id,
    content: escapeHtml(row.comment_content),
    createdAt: row.comment_created_at,
    author: { id: row.comment_author_id, displayName: row.comment_author_name },
  };
}
