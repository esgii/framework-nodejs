import {
  from,
  json,
  UnprocessableError,
  v,
  type Controller,
} from "@carnet/framework";
import { listUsersQuery, MAX_PAGE_SIZE } from "../schemas.js";

/** Ce que l'admin voit d'un compte. Jamais le hash du mot de passe. */
const adminUserRow = v.object({
  id: v.number(),
  email: v.string(),
  display_name: v.string(),
  role: v.enum(["user", "admin"]),
});

/**
 * GET /v1/admin/users?size=20&offset=0 : la liste des comptes (APP-15, § 3.1).
 *
 * Réservée aux admins par le groupe de routes (routes.ts), pas par ce contrôleur :
 * - sans jeton ou jeton invalide → 401 (authenticate) ;
 * - jeton valide mais rôle « user » → 403 (requireRole("admin")) ;
 * - rôle « admin » → 200.
 * Le contrôleur n'est donc jamais appelé par quelqu'un qui n'a pas le droit.
 *
 * Paginée comme toutes les listes (§ 3.4) : une taille trop grande est ramenée à MAX_PAGE_SIZE.
 */
export const listUsers: Controller = async ({ query, db }) => {
  // La query arrive en texte (?size=20) : le schéma la convertit et la vérifie (422 sinon).
  const parsed = listUsersQuery.parse(Object.fromEntries(query));
  if (!parsed.ok) throw new UnprocessableError(parsed.errors);

  const size = Math.min(parsed.value.size, MAX_PAGE_SIZE);
  // paginate() passe chaque ligne par le schéma (QB-09, § 2.11) : la page est déjà typée.
  const page = await from("users")
    .select("id", "email", "display_name", "role")
    .orderBy("id")
    .paginate(db, { size, offset: parsed.value.offset }, adminUserRow);

  const items = page.items.map((user) => ({
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
  }));

  return json({
    items,
    total: page.total,
    size: page.size,
    offset: page.offset,
  });
};
