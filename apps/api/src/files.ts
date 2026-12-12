import { url } from "@carnet/framework";

/** Utilisée par : toProfile (controllers/users.ts), createStep (controllers/steps.ts), toV2, toDetail, toStep, toJourney (controllers/journeys.ts). */
export function fileUrl(name: unknown): string | null {
  return typeof name === "string" && name !== ""
    ? url("public.files.show", { path: name })
    : null;
}
