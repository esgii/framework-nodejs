/**
 * Diffusion par salles (BON-01, et réutilisable par le WebSocket de BON-02).
 *
 * Une salle est un nom libre ("journey:7"). Chaque abonné d'une salle reçoit tout ce qui y est publié ;
 * les autres salles ne reçoivent rien. Tout se passe en mémoire, dans ce processus.
 *
 *   const hub = createEventHub<ActivityEvent>();
 *   const unsubscribe = hub.subscribe("journey:7", (event) => channel.send(event));
 *   hub.publish("journey:7", { event: "comment.created", data: comment });
 *   unsubscribe();
 */
export interface EventHub<T> {
    /** Abonne `listener` à la salle ; renvoie la fonction qui le désabonne (sans effet si appelée deux fois). */
    subscribe(room: string, listener: (event: T) => void): () => void;
    /** Envoie `event` à chaque abonné de la salle ; renvoie le nombre d'abonnés touchés. */
    publish(room: string, event: T): number;
    /** Le nombre d'abonnés d'une salle (0 si elle n'existe pas). */
    size(room: string): number;
}

export function createEventHub<T>(): EventHub<T> {
    const rooms = new Map<string, Set<(event: T) => void>>();

    return {
        subscribe(room, listener) {
            const listeners = rooms.get(room) ?? new Set();
            listeners.add(listener);
            rooms.set(room, listeners);
            return () => {
                listeners.delete(listener);
                // Une salle vide est retirée : la Map ne grossit pas avec chaque carnet visité.
                if (listeners.size === 0 && rooms.get(room) === listeners) rooms.delete(room);
            };
        },

        publish(room, event) {
            const listeners = rooms.get(room);
            if (listeners === undefined) return 0;
            // Copie : un abonné qui se désabonne pendant la diffusion ne fait pas sauter le suivant.
            const snapshot = [...listeners];
            for (const listener of snapshot) {
                listener(event);
            }
            return snapshot.length;
        },

        size(room) {
            return rooms.get(room)?.size ?? 0;
        },
    };
}
