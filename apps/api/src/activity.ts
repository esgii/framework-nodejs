import { createEventHub, type EventHub, type ServerEvent } from "@carnet/framework";

export type Activity = EventHub<ServerEvent>;

/**
 * Crée le fil d'activité des carnets : un hub d'événements avec une salle par carnet.
 * Utilisée par : createApp (app.ts).
 */
export function createActivity(): Activity {
  return createEventHub<ServerEvent>();
}

/**
 * Donne le nom de la salle d'un carnet dans le fil d'activité (« journey:5 »).
 * Utilisée par : createComment, deleteComment, streamJourneyActivity (controllers/comments.ts), createStep (controllers/steps.ts).
 */
export function journeyRoom(journeyId: number): string {
  return `journey:${journeyId}`;
}
