import {
  createValidator,
  from,
  v,
  type Column,
  type DbHandle,
  type Infer,
  type Schema,
  type SelectQuery,
  type SortMap,
} from "@carnet/framework";
import type { ListJourneysQuery } from "../schemas.js";

/**
 * Les requêtes SQL des carnets, écrites avec le Query Builder du framework.
 * Aucune notion HTTP ici : on reçoit des filtres déjà validés, on renvoie des objets typés.
 */

// ─── Décodage des lignes ──────────────────────────────────────────────────

/** Une date avec heure (timestamptz) : le driver pg la transforme en objet Date. */
const date = createValidator<Date>((input) =>
  input instanceof Date
    ? { ok: true, value: input }
    : {
        ok: false,
        errors: [{ field: "", code: "type", message: "Expected a date" }],
      },
);

/** "5" → "05". */
const pad = (n: number): string => String(n).padStart(2, "0");

/**
 * Un jour sans heure (colonne date). pg le lit comme une Date à minuit, heure locale :
 * on le remet en "2026-05-01", sinon le JSON afficherait "2026-04-30T22:00:00.000Z".
 */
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
 * Vérifie une ligne avec un schéma (QB-09). Une ligne qui ne correspond pas :
 * le code et la base ne sont pas d'accord, c'est un bug (500), jamais la faute du client.
 */
export function decode<T>(schema: Schema<T>, row: unknown): T {
  const result = schema.parse(row);
  if (!result.ok) throw new Error("Unexpected row shape from the database");
  return result.value;
}

/** Les champs d'un carnet et de son auteur, communs à la liste et au détail. */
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

/** Un carnet seul (détail v2). */
const journeyRow = v.object(journeyFields);
export type JourneyRow = Infer<typeof journeyRow>;

/** Un carnet avec ses compteurs (liste, détail v1). */
const journeyListRow = v.object({
  ...journeyFields,
  step_count: v.number({ int: true }),
  comment_count: v.number({ int: true }),
});
export type JourneyListRow = Infer<typeof journeyListRow>;

/** Une étape. Les colonnes sont renommées step_* pour ne pas se mélanger avec celles du carnet. */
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

/** Un commentaire et son auteur (aussi utilisé par les routes des commentaires, APP-27 et APP-28). */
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

/** Juste les identifiants : après un LEFT JOIN, ils sont null quand il n'y a ni étape ni commentaire. */
const joinedIds = v.object({
  step_id: v.number({ int: true }).nullable(),
  comment_id: v.number({ int: true }).nullable(),
});

// ─── Requêtes communes ────────────────────────────────────────────────────

/** Clé de tri envoyée par le client → colonne écrite dans le code (QB-02). */
const SORTS: SortMap = {
  created: "j.created_at",
  steps: "step_count",
  comments: "comment_count",
};

/**
 * Chaque carnet avec son auteur, son nombre d'étapes et de commentaires.
 * Elle lit tout ce dont la liste v1, la liste v2 et le détail v1 ont besoin.
 *
 * Deux LEFT JOIN : un carnet sans étape ni commentaire reste là (compteurs à 0).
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

/**
 * Qui voit quoi : tout le monde voit les carnets publics ;
 * une personne connectée voit en plus ses propres carnets privés.
 */
function readableBy(query: SelectQuery, viewerId: number | null): SelectQuery {
  if (viewerId === null) {
    return query.where("j.visibility", "=", "public");
  }
  // Entre parenthèses : (public OU à moi) ET les autres conditions.
  return query.whereGroup((g) =>
    g
      .where("j.visibility", "=", "public")
      .orWhere("j.author_id", "=", viewerId),
  );
}

// ─── Liste (APP-20, APP-21) ───────────────────────────────────────────────

/** Une page de carnets et le nombre total de carnets qui correspondent aux filtres. */
export interface JourneyPage {
  readonly items: JourneyListRow[];
  readonly total: number;
  readonly size: number;
  readonly offset: number;
}

/** Liste paginée des carnets lisibles par `viewerId`, avec filtres, recherche et tri (APP-20). */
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

  // Tri demandé, puis l'id : deux carnets à égalité gardent toujours le même ordre,
  // sinon un carnet pourrait apparaître sur deux pages ou sur aucune.
  query = query
    .sortBy(filters.sort, SORTS, filters.direction)
    .orderBy("j.id", filters.direction);

  const page = await query.paginate(db, {
    size: filters.size,
    offset: filters.offset,
  });

  // paginate() renvoie des lignes non vérifiées : chacune passe par le schéma (QB-09).
  const items = page.items.map((row) => decode(journeyListRow, row));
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

// ─── Détail v1 (APP-23) ───────────────────────────────────────────────────

/**
 * Un carnet lisible par `viewerId`, avec son auteur et ses compteurs ; null s'il n'existe pas
 * OU s'il est privé et appartient à quelqu'un d'autre : les deux cas sont volontairement confondus.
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

/**
 * Vrai si `viewerId` peut lire ce carnet (public, ou à elle) ; faux s'il n'existe pas ou s'il est
 * privé et à quelqu'un d'autre. Plus légère que findJourney : ni jointure ni compteur.
 * Utilisée avant de commenter ou de lister les commentaires (APP-27, APP-28).
 */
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

/** Les étapes d'un carnet, dans l'ordre de leur position (puis l'id, en cas d'égalité). */
export function stepsOf(db: DbHandle, journeyId: number): Promise<StepRow[]> {
  return from("steps", "s")
    .select(...STEP_COLUMNS)
    .where("s.journey_id", "=", journeyId)
    .orderBy("s.position")
    .orderBy("s.id")
    .all(db, stepRow);
}

// ─── Détail v2 (APP-23) : tout en un seul aller-retour ─────────────────────

/** Un carnet avec ses étapes et ses commentaires. */
export interface JourneyDetail {
  readonly journey: JourneyRow;
  readonly steps: StepRow[];
  readonly comments: CommentRow[];
}

/**
 * Le carnet, son auteur, ses étapes et ses commentaires en UNE seule requête SQL (§ 3.3).
 *
 * La requête renvoie une ligne par couple (étape, commentaire) : 3 étapes × 2 commentaires = 6 lignes,
 * chacune répétant le carnet. On reconstruit ensuite les listes en gardant chaque étape
 * et chaque commentaire une seule fois (par son id).
 *
 * Le tri des lignes donne directement le bon ordre : étapes par position, commentaires
 * du plus ancien au plus récent. ASC place les NULL (pas d'étape, pas de commentaire) à la fin.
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
    // Une 2e jointure sur users, sous un autre alias : l'auteur de chaque commentaire.
    .leftJoin("users", "cu", "cu.id", "c.author_id");

  const rows = await readableBy(query, viewerId)
    .where("j.id", "=", journeyId)
    .orderBy("s.position")
    .orderBy("s.id")
    .orderBy("c.created_at")
    .orderBy("c.id")
    // Les lignes restent « unknown » : chaque morceau est vérifié ci-dessous avec son schéma.
    .all(db, (row: unknown) => row);

  const [first] = rows;
  if (first === undefined) return null;

  const steps = new Map<number, StepRow>();
  const comments = new Map<number, CommentRow>();
  for (const row of rows) {
    const ids = decode(joinedIds, row);
    // Une Map garde l'ordre d'insertion : le premier passage d'une étape fixe sa place.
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
