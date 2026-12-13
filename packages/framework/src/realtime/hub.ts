export interface EventHub<T> {
    subscribe(room: string, listener: (event: T) => void): () => void;
    publish(room: string, event: T): number;
    size(room: string): number;
}

/**
 * Crée un hub d'événements en mémoire, avec des salles auxquelles on s'abonne et dans lesquelles on publie.
 * Utilisée par : createActivity (apps/api/src/activity.ts).
 */
export function createEventHub<T>(): EventHub<T> {
    const rooms = new Map<string, Set<(event: T) => void>>();

    return {
        subscribe(room, listener) {
            const listeners = rooms.get(room) ?? new Set();
            listeners.add(listener);
            rooms.set(room, listeners);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0 && rooms.get(room) === listeners) rooms.delete(room);
            };
        },

        publish(room, event) {
            const listeners = rooms.get(room);
            if (listeners === undefined) return 0;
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
