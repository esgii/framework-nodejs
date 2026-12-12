import {
  createValidator,
  from,
  v,
  type Column,
  type DbHandle,
  type Infer,
  type Page,
  type Schema,
  type SelectQuery,
  type SortMap,
} from "@carnet/framework";
import type { ListJourneysQuery } from "../schemas.js";

const date = createValidator<Date>((input) =>
  input instanceof Date
    ? { ok: true, value: input }
    : {
        ok: false,
        errors: [{ field: "", code: "type", message: "Expected a date" }],
      },
);

/**
 * Complète un nombre à deux chiffres (5 → "05").
 * Utilisée par : le validateur day (queries/journeys.ts).
 */
const pad = (n: number): string => String(n).padStart(2, "0");

const day = createValidator<string>((input) =>
  input instanceof Date
    ? {
        ok: true,
        value: `${input.getFullYear()}-${pad(input.getMonth() + 1)}-${pad(input.getDate())}`,
      }
    : {
        ok: false,
        errors: [{ field: "", code: "type", message: "Expected a day" }],
      },
);

/**
 * Vérifie une ligne de la base avec un schéma, sinon erreur 500.
 * Utilisée par : findJourneyDetail (queries/journeys.ts).
 */
function decode<T>(schema: Schema<T>, row: unknown): T {
  const result = schema.parse(row);
  if (!result.ok) throw new Error("Unexpected row shape from the database");
  return result.value;
}

const journeyFields = {
  id: v.number({ int: true }),
  title: v.string(),
  summary: v.string(),
  created_at: date,
  updated_at: date,
  cover_path: v.string().nullable(),
  author_id: v.number({ int: true }),
  author_name: v.string(),
};

const journeyRow = v.object(journeyFields);
export type JourneyRow = Infer<typeof journeyRow>;

const journeyListRow = v.object({
  ...journeyFields,
  step_count: v.number({ int: true }),
  comment_count: v.number({ int: true }),
});
export type JourneyListRow = Infer<typeof journeyListRow>;

const stepRow = v.object({
  step_id: v.number({ int: true }),
  step_title: v.string(),
  step_description: v.string(),
  step_photo_path: v.string().nullable(),
  step_position: v.number({ int: true }),
  step_date: day.nullable(),
});
export type StepRow = Infer<typeof stepRow>;

const STEP_COLUMNS: readonly Column[] = [
  ["s.id", "step_id"],
  ["s.title", "step_title"],
  ["s.description", "step_description"],
  ["s.photo_path", "step_photo_path"],
  ["s.position", "step_position"],
  ["s.date", "step_date"],
];

export const commentRow = v.object({
  comment_id: v.number({ int: true }),
  comment_content: v.string(),
  comment_created_at: date,
  comment_author_id: v.number({ int: true }),
  comment_author_name: v.string(),
});
export type CommentRow = Infer<typeof commentRow>;

export const COMMENT_COLUMNS: readonly Column[] = [
  ["c.id", "comment_id"],
  ["c.content", "comment_content"],
  ["c.created_at", "comment_created_at"],
  ["cu.id", "comment_author_id"],
  ["cu.display_name", "comment_author_name"],
];

const joinedIds = v.object({
  step_id: v.number({ int: true }).nullable(),
  comment_id: v.number({ int: true }).nullable(),
});

const SORTS: SortMap = {
  created: "j.created_at",
  steps: "step_count",
  comments: "comment_count",
};

/**
 * Construit la requête des carnets avec leur auteur et leurs nombres d'étapes et de commentaires.
 * Utilisée par : listJourneys, findJourney (queries/journeys.ts).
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
      .join("users", "u", "u.id", "j.author_id")
      .leftJoin("steps", "s", "s.journey_id", "j.id")
      .leftJoin("visible_comments", "c", "c.journey_id", "j.id")
      .groupBy("j.id", "u.id")
  );
}

/**
 * Limite la requête aux carnets publics, plus ceux de la personne connectée.
 * Utilisée par : listJourneys, findJourney, isReadable, findJourneyDetail (queries/journeys.ts).
 */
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

export type JourneyPage = Page<JourneyListRow>;

/** Utilisée par : listJourneysV1, listJourneysV2 (controllers/journeys.ts). */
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

  query = query
    .sortBy(filters.sort, SORTS, filters.direction)
    .orderBy("j.id", filters.direction);

  return query.paginate(
    db,
    { size: filters.size, offset: filters.offset },
    journeyListRow,
  );
}

const tagRow = v.object({
  journey_id: v.number({ int: true }),
  name: v.string(),
});

/**
 * Renvoie les tags de plusieurs carnets en une seule requête (id du carnet → noms triés).
 * Utilisée par : listJourneysV2 (controllers/journeys.ts).
 */
export async function tagsByJourney(
  db: DbHandle,
  journeyIds: readonly number[],
): Promise<Map<number, string[]>> {
  const tags = new Map<number, string[]>();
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

/**
 * Renvoie un carnet lisible avec son auteur et ses compteurs, ou null.
 * Utilisée par : showJourneyV1 (controllers/journeys.ts).
 */
export function findJourney(
  db: DbHandle,
  journeyId: number,
  viewerId: number | null,
): Promise<JourneyListRow | null> {
  return readableBy(baseQuery(), viewerId)
    .where("j.id", "=", journeyId)
    .first(db, journeyListRow);
}

/** Utilisée par : createComment, listJourneyComments, streamJourneyActivity (comments/controllers.ts). */
export async function isReadable(
  db: DbHandle,
  journeyId: number,
  viewerId: number | null,
): Promise<boolean> {
  const row = await readableBy(from("journeys", "j").select("j.id"), viewerId)
    .where("j.id", "=", journeyId)
    .first(db, v.object({ id: v.number({ int: true }) }));
  return row !== null;
}

/**
 * Renvoie les étapes d'un carnet, triées par position.
 * Utilisée par : showJourneyV1 (controllers/journeys.ts).
 */
export function stepsOf(db: DbHandle, journeyId: number): Promise<StepRow[]> {
  return from("steps", "s")
    .select(...STEP_COLUMNS)
    .where("s.journey_id", "=", journeyId)
    .orderBy("s.position")
    .orderBy("s.id")
    .all(db, stepRow);
}

export interface JourneyDetail {
  readonly journey: JourneyRow;
  readonly steps: StepRow[];
  readonly comments: CommentRow[];
}

/**
 * Renvoie un carnet avec ses étapes et ses commentaires en une seule requête SQL, ou null.
 * Utilisée par : showJourneyV2 (controllers/journeys.ts).
 */
export async function findJourneyDetail(
  db: DbHandle,
  journeyId: number,
  viewerId: number | null,
): Promise<JourneyDetail | null> {
  const query = from("journeys", "j")
    .select(
      "j.id",
      "j.title",
      "j.summary",
      "j.created_at",
      "j.updated_at",
      "j.cover_path",
    )
    .select(["u.id", "author_id"], ["u.display_name", "author_name"])
    .select(...STEP_COLUMNS)
    .select(...COMMENT_COLUMNS)
    .join("users", "u", "u.id", "j.author_id")
    .leftJoin("steps", "s", "s.journey_id", "j.id")
    .leftJoin("visible_comments", "c", "c.journey_id", "j.id")
    .leftJoin("users", "cu", "cu.id", "c.author_id");

  const rows = await readableBy(query, viewerId)
    .where("j.id", "=", journeyId)
    .orderBy("s.position")
    .orderBy("s.id")
    .orderBy("c.created_at")
    .orderBy("c.id")
    .all(db, (row: unknown) => row);

  const [first] = rows;
  if (first === undefined) return null;

  const steps = new Map<number, StepRow>();
  const comments = new Map<number, CommentRow>();
  for (const row of rows) {
    const ids = decode(joinedIds, row);
    if (ids.step_id !== null && !steps.has(ids.step_id)) {
      steps.set(ids.step_id, decode(stepRow, row));
    }
    if (ids.comment_id !== null && !comments.has(ids.comment_id)) {
      comments.set(ids.comment_id, decode(commentRow, row));
    }
  }

  return {
    journey: decode(journeyRow, first),
    steps: [...steps.values()],
    comments: [...comments.values()],
  };
}
