import { v, type Infer } from "@carnet/framework";

/**
 * Les schémas de validation de l'app : un par route d'écriture, plus les paramètres de liste.
 * Toute donnée du client passe par l'un d'eux avant d'atteindre la base (§ 3.4).
 *
 * Aucun author_id, user_id ni owner_id ici : l'auteur est toujours déduit du jeton (ctx.user).
 * v.object ne garde que les clés déclarées : si le client envoie author_id, il est supprimé.
 *
 * Les fichiers (avatar, couverture, photo d'étape) ne passent pas par ces schémas :
 * ils arrivent par le téléversement.
 */

/** Taille d'une page de liste. Au-delà, le contrôleur ramène au maximum au lieu de refuser (§ 3.4). */
export const MAX_PAGE_SIZE = 50;

/** Un nom affiché : espaces autour retirés, jamais vide. */
const displayName = v.string({ trim: true, min: 1, max: 50 });

/** Une date sans heure, au format de la base (colonne date) : 2026-05-01. */
const day = v.string({ regex: /^\d{4}-\d{2}-\d{2}$/ });

/** Pagination commune : ?size=20&offset=40. Les valeurs de la query sont des chaînes, d'où coerce. */
const size = v.number({ int: true, min: 1, coerce: true }).default(20);
const offset = v.number({ int: true, min: 0, coerce: true }).default(0);

// ─── Comptes ──────────────────────────────────────────────────────────────

/** POST /auth/register. 72 octets max : bcrypt ignore la suite (hashPassword le revérifie). */
export const registerBody = v.object({
  email: v.email(),
  password: v.string({ min: 8, max: 72 }),
  displayName,
});
export type RegisterBody = Infer<typeof registerBody>;

/** POST /auth/login. Pas de longueur minimale ici : un mot de passe faux reçoit la même réponse qu'un compte inconnu. */
export const loginBody = v.object({
  email: v.email(),
  password: v.string({ min: 1, max: 72 }),
});
export type LoginBody = Infer<typeof loginBody>;

/** PATCH /me. Le rôle n'est jamais modifiable par le client : il n'est pas dans le schéma. */
export const updateProfileBody = v.object({
  displayName,
});
export type UpdateProfileBody = Infer<typeof updateProfileBody>;

/** GET /admin/users?size=20&offset=0 : la liste des comptes, réservée aux admins. */
export const listUsersQuery = v.object({
  size,
  offset,
});
export type ListUsersQuery = Infer<typeof listUsersQuery>;

// ─── Carnets ──────────────────────────────────────────────────────────────

const title = v.string({ trim: true, min: 1, max: 120 });
const summary = v.string({ trim: true, max: 2000 });
const visibility = v.enum(["public", "private"]);

/** POST /journeys. L'auteur vient du jeton. Un nouveau carnet est privé par défaut. */
export const createJourneyBody = v.object({
  title,
  summary: summary.default(""),
  visibility: visibility.default("private"),
});
export type CreateJourneyBody = Infer<typeof createJourneyBody>;

/** PATCH /journeys/{journeyId}. Chaque champ est facultatif : on ne modifie que ce qui est envoyé. */
export const updateJourneyBody = v.object({
  title: title.optional(),
  summary: summary.optional(),
  visibility: visibility.optional(),
});
export type UpdateJourneyBody = Infer<typeof updateJourneyBody>;

/** GET /journeys?author=3&visibility=public&q=lisbonne&sort=steps&direction=desc&size=20&offset=0 */
export const listJourneysQuery = v.object({
  author: v.number({ int: true, positive: true, coerce: true }).optional(),
  visibility: visibility.optional(),
  /** Recherche plein texte sur le titre et le résumé. */
  q: v.string({ trim: true, min: 1, max: 100 }).optional(),
  /** Clés de tri traduites en colonnes par une table de correspondance (QB-02). */
  sort: v.enum(["created", "steps", "comments"]).default("created"),
  direction: v.enum(["asc", "desc"]).default("desc"),
  size,
  offset,
});
export type ListJourneysQuery = Infer<typeof listJourneysQuery>;

// ─── Étapes ───────────────────────────────────────────────────────────────

/**
 * POST /journeys/{journeyId}/steps. Le carnet vient du chemin, jamais du corps.
 * Envoyé en multipart (photo) : tous les champs arrivent en texte, d'où coerce sur la position.
 */
export const createStepBody = v.object({
  title,
  description: v.string({ trim: true, max: 5000 }).default(""),
  position: v.number({ int: true, min: 1, coerce: true }),
  date: day.optional(),
});
export type CreateStepBody = Infer<typeof createStepBody>;

/** PATCH /journeys/{journeyId}/steps/{stepId}/position : la nouvelle place de l'étape. */
export const moveStepBody = v.object({
  position: v.number({ int: true, min: 1 }),
});
export type MoveStepBody = Infer<typeof moveStepBody>;

// ─── Commentaires ─────────────────────────────────────────────────────────

/** POST /journeys/{journeyId}/comments. Texte brut : il sera échappé à l'affichage. */
export const createCommentBody = v.object({
  content: v.string({ trim: true, min: 1, max: 2000 }),
});
export type CreateCommentBody = Infer<typeof createCommentBody>;

/** GET /journeys/{journeyId}/comments?size=20&offset=0 */
export const listCommentsQuery = v.object({
  size,
  offset,
});
export type ListCommentsQuery = Infer<typeof listCommentsQuery>;
