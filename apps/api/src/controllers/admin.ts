import {
  from,
  json,
  UnprocessableError,
  v,
  type Controller,
} from "@carnet/framework";
import { listUsersQuery, MAX_PAGE_SIZE } from "../schemas.js";

const adminUserRow = v.object({
  id: v.number(),
  email: v.string(),
  display_name: v.string(),
  role: v.enum(["user", "admin"]),
});

/** Utilisée par : la route GET /admin/users (routes.ts), réservée aux admins. */
export const listUsers: Controller = async ({ query, db }) => {
  const parsed = listUsersQuery.parse(Object.fromEntries(query));
  if (!parsed.ok) throw new UnprocessableError(parsed.errors);

  const size = Math.min(parsed.value.size, MAX_PAGE_SIZE);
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
