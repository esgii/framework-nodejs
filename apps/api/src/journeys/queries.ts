import {
  createValidator,
  from,
  v,
  type DbHandle,
  type Infer,
  type SelectQuery,
  type SortMap,
} from "@carnet/framework";
import type { ListJourneysQuery } from "../schemas.ts";

/** Une date lue dans PostgreSQL : le driver pg transforme timestamptz en objet Date. */
const date = createValidator<Date>((input) =>
  input instanceof Date
    ? { ok: true, value: input }
    : {
        ok: false,
        errors: [{ field: "", code: "type", message: "Expected a date" }],
      },
);

/** Une ligne de la liste, telle que la base la renvoie. */
const journeyListRow = v.object({
  id: v.number({ int: true }),
  title: v.string(),
  summary: v.string(),
  created_at: date,
  updated_at: date,
  cover_path: v.string().nullable(),
  author_id: v.number({ int: true }),
  author_name: v.string(),
  step_count: v.number({ int: true }),
  comment_count: v.number({ int: true }),
});
export type JourneyListRow = Infer<typeof journeyListRow>;

/** Clé de tri du client → colonne écrite dans le code (QB-02). */
const SORTS: SortMap = {
  created: "j.created_at",
  steps: "step_count",
  comments: "comment_count",
};

export interface JourneyPage {
  readonly items: JourneyListRow[];
  readonly total: number;
  readonly size: number;
  readonly offset: number;
}

/**
 * La requête de base de la liste : chaque carnet avec son auteur, son nombre d'étapes et de commentaires.
 * Elle lit tout ce dont la v1 et la v2 ont besoin : chaque version choisit ensuite ses champs.
 *
 * Deux LEFT JOIN : un carnet sans étape ni commentaire reste dans la liste (compteurs à 0).
 * COUNT(DISTINCT) : sans lui, 3 étapes × 2 commentaires = 6 lignes, donc 6 étapes comptées.
 * GROUP BY j.id, u.id : une ligne par carnet. PostgreSQL accepte les autres colonnes de j et de u
 * parce que j.id et u.id sont leurs clés primaires.
 */
function baseQuery(): SelectQuery {
  return (
    from("journeys", "j")
      .select(
        "j.id",
        "j.title",
        "j.summary",
        "j.created_at",
        "j.updated_at",
        "j.cover_path",
      )
      .select(["u.id", "author_id"], ["u.display_name", "author_name"])
      .countDistinct("s.id", "step_count")
      .countDistinct("c.id", "comment_count")
      // INNER JOIN : un carnet a toujours un auteur (author_id NOT NULL).
      .join("users", "u", "u.id", "j.author_id")
      .leftJoin("steps", "s", "s.journey_id", "j.id")
      .leftJoin("visible_comments", "c", "c.journey_id", "j.id")
      .groupBy("j.id", "u.id")
  );
}

/** Tout le monde voit les carnets publics ; une personne connectée voit en plus les siens. */
function readableBy(query: SelectQuery, viewerId: number | null): SelectQuery {
  if (viewerId === null) {
    return query.where("j.visibility", "=", "public");
  }
  return query.whereGroup((g) =>
    g
      .where("j.visibility", "=", "public")
      .orWhere("j.author_id", "=", viewerId),
  );
}

export async function listJourneys(
  db: DbHandle,
  filters: ListJourneysQuery,
  viewerId: number | null,
): Promise<JourneyPage> {
  let query = readableBy(baseQuery(), viewerId);

  if (filters.author !== undefined)
    query = query.where("j.author_id", "=", filters.author);
  if (filters.visibility !== undefined)
    query = query.where("j.visibility", "=", filters.visibility);
  if (filters.q !== undefined)
    query = query.whereSearch(["j.title", "j.summary"], filters.q);

  // Tri demandé, puis l'id : à égalité, l'ordre reste stable d'une page à l'autre.
  query = query
    .sortBy(filters.sort, SORTS, filters.direction)
    .orderBy("j.id", filters.direction);

  const page = await query.paginate(db, {
    size: filters.size,
    offset: filters.offset,
  });

  // paginate() renvoie des lignes non vérifiées : chacune passe par le schéma (QB-09).
  const items = page.items.map((row) => {
    const result = journeyListRow.parse(row);
    if (!result.ok) throw new Error("Unexpected row shape in journeys list");
    return result.value;
  });

  return { items, total: page.total, size: page.size, offset: page.offset };
}

/** Une ligne de la requête des tags. */
const tagRow = v.object({
  journey_id: v.number({ int: true }),
  name: v.string(),
});

/**
 * Les tags de plusieurs carnets en une seule requête : id du carnet → noms des tags, triés.
 *
 * Pourquoi pas dans la requête principale ? Joindre les tags multiplierait encore les lignes
 * (étapes × commentaires × tags). Une 2e requête pour toute la page reste simple :
 * WHERE journey_id IN (3, 1, 2), et jamais une requête par carnet.
 */
export async function tagsByJourney(
  db: DbHandle,
  journeyIds: readonly number[],
): Promise<Map<number, string[]>> {
  const tags = new Map<number, string[]>();
  // Page vide : rien à chercher, pas de requête.
  if (journeyIds.length === 0) return tags;

  const rows = await from("journey_tags", "jt")
    .select("jt.journey_id", "t.name")
    .join("tags", "t", "t.id", "jt.tag_id")
    .whereIn("jt.journey_id", journeyIds)
    .orderBy("t.name")
    .all(db, tagRow);

  for (const row of rows) {
    const list = tags.get(row.journey_id) ?? [];
    list.push(row.name);
    tags.set(row.journey_id, list);
  }
  return tags;
}
