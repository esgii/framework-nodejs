import { escapeHtml } from "@carnet/framework";
import type { CommentRow } from "../journeys/queries.js";

/**
 * Un commentaire, tel que le client le reçoit (§ 3.2).
 *
 * Le contenu est stocké tel quel en base (texte brut) et échappé ICI, au moment de l'afficher :
 * « <b>Super</b> » est renvoyé « &lt;b&gt;Super&lt;/b&gt; ». Un client qui l'insère dans sa page
 * affiche les balises comme du texte, sans les exécuter.
 *
 * Utilisé par toutes les réponses qui contiennent des commentaires (création, liste, détail v2) :
 * un seul endroit, donc impossible d'oublier l'échappement sur une route.
 */
export function toComment(row: CommentRow) {
  return {
    id: row.comment_id,
    content: escapeHtml(row.comment_content),
    createdAt: row.comment_created_at,
    author: { id: row.comment_author_id, displayName: row.comment_author_name },
  };
}
