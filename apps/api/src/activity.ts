import { createEventHub, type EventHub, type ServerEvent } from "@carnet/framework";

/**
 * Le fil d'activité des carnets (BON-01, § 4.1) : une salle par carnet.
 * Les contrôleurs d'écriture y publient (nouvelle étape, nouveau commentaire, commentaire supprimé),
 * et chaque lecteur connecté à GET /journeys/{id}/events reçoit l'événement en direct.
 *
 * Créé une fois par createApp() et transmis aux routes, comme les métriques :
 * pas de variable globale, donc chaque test a son propre fil.
 */
export type Activity = EventHub<ServerEvent>;

export function createActivity(): Activity {
  return createEventHub<ServerEvent>();
}

/** Le nom de la salle d'un carnet. */
export function journeyRoom(journeyId: number): string {
  return `journey:${journeyId}`;
}
