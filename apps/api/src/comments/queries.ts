import { from, insert, type DbHandle } from "@carnet/framework";
import type { ListCommentsQuery } from "../schemas.js";
import { COMMENT_COLUMNS, commentRow, decode, type CommentRow } from "../journeys/queries.js";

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

/** Une page de commentaires et le nombre total de commentaires visibles du carnet. */
export interface CommentPage {
  readonly items: CommentRow[];
  readonly total: number;
  readonly size: number;
  readonly offset: number;
}

/**
 * APP-28 : les commentaires visibles d'un carnet, du plus ancien au plus récent, une page à la fois.
 *
 * visible_comments (vue d'A5) écarte les commentaires supprimés (APP-29) : ils ne sont ni listés
 * ni comptés dans le total. L'id départage deux commentaires écrits à la même date :
 * sans lui, l'ordre pourrait changer d'une page à l'autre et un commentaire apparaître deux fois.
 */
export async function listComments(
  db: DbHandle,
  journeyId: number,
  page: ListCommentsQuery,
): Promise<CommentPage> {
  const result = await commentQuery()
    .where("c.journey_id", "=", journeyId)
    .orderBy("c.created_at", "asc")
    .orderBy("c.id", "asc")
    .paginate(db, page);

  // paginate() renvoie des lignes non vérifiées : chacune passe par le schéma (QB-09).
  const items = result.items.map((row) => decode(commentRow, row));
  return { items, total: result.total, size: result.size, offset: result.offset };
}
