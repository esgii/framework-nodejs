import type { DatabaseHandle } from "@carnet/framework";

/**
 * La base de l'app, donnée par le kernel au démarrage (main.ts).
 * Les contrôleurs l'utilisent avec les builders : insert(...).run(db()).
 *
 * Elle est rangée ici plutôt qu'importée depuis main.ts : main importe les routes,
 * les routes importent les contrôleurs ; si les contrôleurs importaient main, on tournerait en rond.
 */
let handle: DatabaseHandle | undefined;

/** Appelé une seule fois par main.ts, juste après createKernel. */
export function setDatabase(database: DatabaseHandle): void {
    handle = database;
}

/** La base ; lève si on s'en sert avant le démarrage (ce serait un bug de main.ts). */
export function db(): DatabaseHandle {
    if (handle === undefined) {
        throw new Error("Database not ready: setDatabase() must be called in main.ts");
    }
    return handle;
}
