import { from, insert, type DbHandle } from "@carnet/framework";
import { COMMENT_COLUMNS, commentRow, type CommentRow } from "../journeys/queries.js";

/**
 * Les requêtes SQL des commentaires, écrites avec le Query Builder du framework.
 * Aucune notion HTTP ici : les droits sont vérifiés par le contrôleur avant d'arriver là.
 */

/** Un commentaire visible (pas supprimé) avec son auteur, sous les mêmes noms que dans le détail v2. */
function commentQuery() {
  return from("visible_comments", "c")
    .select(...COMMENT_COLUMNS)
    // INNER JOIN : un commentaire a toujours un auteur (author_id NOT NULL).
    .join("users", "cu", "cu.id", "c.author_id");
}

/**
 * APP-27 : enregistre un commentaire et le relit avec le nom de son auteur.
 * Le contenu est enregistré tel quel (texte brut) : il est échappé à l'affichage (toComment).
 */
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

  // Relu par la même requête que la liste : la réponse a exactement la même forme.
  const comment = await commentQuery().where("c.id", "=", id).first(db, commentRow);
  if (comment === null) throw new Error("The comment just created cannot be read back");
  return comment;
}
