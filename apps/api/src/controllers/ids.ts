const MAX_INTEGER = 2_147_483_647;

/**
 * Lit un id du chemin comme un entier PostgreSQL positif, ou null s'il est invalide ou trop grand.
 * Utilisée par : findOwnedJourney (controllers/ownership.ts), showJourneyV1, showJourneyV2 (controllers/journeys.ts), createComment, listJourneyComments, deleteComment, streamJourneyActivity (comments/controllers.ts), canJoinJourney (controllers/live.ts), showAvatar (controllers/users.ts), moveStep (controllers/steps.ts).
 */
export function parseId(raw: string | undefined): number | null {
  if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) return null;
  const id = Number(raw);
  return id > MAX_INTEGER ? null : id;
}
