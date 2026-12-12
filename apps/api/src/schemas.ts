import { v, type Infer } from "@carnet/framework";

export const MAX_PAGE_SIZE = 50;

const displayName = v.string({ trim: true, min: 1, max: 50 });

const day = v.string({ regex: /^\d{4}-\d{2}-\d{2}$/ });

const size = v.number({ int: true, min: 1, coerce: true }).default(20);
const offset = v.number({ int: true, min: 0, coerce: true }).default(0);

export const registerBody = v.object({
  email: v.email(),
  password: v.string({ min: 8, max: 72 }),
  displayName,
});
export type RegisterBody = Infer<typeof registerBody>;

export const loginBody = v.object({
  email: v.email(),
  password: v.string({ min: 1, max: 72 }),
});
export type LoginBody = Infer<typeof loginBody>;

export const updateProfileBody = v.object({
  displayName,
});
export type UpdateProfileBody = Infer<typeof updateProfileBody>;

export const listUsersQuery = v.object({
  size,
  offset,
});
export type ListUsersQuery = Infer<typeof listUsersQuery>;

const title = v.string({ trim: true, min: 1, max: 120 });
const summary = v.string({ trim: true, max: 2000 });
const visibility = v.enum(["public", "private"]);

export const createJourneyBody = v.object({
  title,
  summary: summary.default(""),
  visibility: visibility.default("private"),
});
export type CreateJourneyBody = Infer<typeof createJourneyBody>;

export const updateJourneyBody = v.object({
  title: title.optional(),
  summary: summary.optional(),
  visibility: visibility.optional(),
});
export type UpdateJourneyBody = Infer<typeof updateJourneyBody>;

export const listJourneysQuery = v.object({
  author: v.number({ int: true, positive: true, coerce: true }).optional(),
  visibility: visibility.optional(),
  q: v.string({ trim: true, min: 1, max: 100 }).optional(),
  sort: v.enum(["created", "steps", "comments"]).default("created"),
  direction: v.enum(["asc", "desc"]).default("desc"),
  size,
  offset,
});
export type ListJourneysQuery = Infer<typeof listJourneysQuery>;

export const createStepBody = v.object({
  title,
  description: v.string({ trim: true, max: 5000 }).default(""),
  position: v.number({ int: true, min: 1, coerce: true }),
  date: day.optional(),
});
export type CreateStepBody = Infer<typeof createStepBody>;

export const moveStepBody = v.object({
  position: v.number({ int: true, min: 1 }),
});
export type MoveStepBody = Infer<typeof moveStepBody>;

export const createCommentBody = v.object({
  content: v.string({ trim: true, min: 1, max: 2000 }),
});
export type CreateCommentBody = Infer<typeof createCommentBody>;

export const listCommentsQuery = v.object({
  size,
  offset,
});
export type ListCommentsQuery = Infer<typeof listCommentsQuery>;
