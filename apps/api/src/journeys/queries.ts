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

/** Chaque carnet avec son nombre d'étapes et de commentaires (une ligne par carnet). */
function baseQuery(): SelectQuery {
  return from("journeys", "j")
    .select("j.id", "j.title", "j.summary", "j.created_at")
    .countDistinct("s.id", "step_count")
    .countDistinct("c.id", "comment_count")
    .leftJoin("steps", "s", "s.journey_id", "j.id")
    .leftJoin("visible_comments", "c", "c.journey_id", "j.id")
    .groupBy("j.id");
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
