import { PassThrough } from "node:stream";
import type { HttpResponse } from "../types.ts";

/**
 * Server-Sent Events (BON-01, § 4.1) : une réponse HTTP qui ne se termine pas tout de suite.
 * Le serveur y écrit un événement à chaque fois qu'il se passe quelque chose ; le navigateur
 * les lit avec `new EventSource(url)` et reçoit chaque événement dans `onmessage` ou `addEventListener`.
 *
 * Le format, du texte ligne par ligne, chaque événement terminé par une ligne vide :
 *
 *   event: comment.created
 *   data: {"id":4,"content":"Super"}
 *
 *   : ping            ← une ligne qui commence par « : » est un commentaire, ignoré par le navigateur
 */

/** Un événement à envoyer : son nom (facultatif) et ses données, écrites en JSON. */
export interface ServerEvent {
    /** Le nom lu par `addEventListener(name, …)` côté navigateur ; sans nom : `onmessage`. */
    readonly event?: string;
    /** N'importe quelle valeur JSON. */
    readonly data: unknown;
    /** Un identifiant : le navigateur le renvoie dans Last-Event-ID s'il se reconnecte. */
    readonly id?: string;
}

/** Ce que le contrôleur reçoit pour parler au client tant que la connexion est ouverte. */
export interface EventChannel {
    /** Envoie un événement ; false si la connexion est déjà fermée (l'événement est perdu). */
    send(event: ServerEvent): boolean;
    /** Termine le flux côté serveur. */
    close(): void;
    /** Vrai une fois la connexion fermée, par le serveur ou par le client. */
    readonly closed: boolean;
}

/**
 * Appelée une fois, à l'ouverture du flux. Elle peut renvoyer une fonction de nettoyage,
 * appelée une seule fois quand la connexion se ferme (par exemple : se désabonner).
 */
export type EventStreamOpener = (channel: EventChannel) => (() => void) | void;

export interface SseOptions {
    /** Intervalle des « pings », en millisecondes. 15 s par défaut ; 0 pour ne pas en envoyer. */
    readonly heartbeatMs?: number;
}

/** Un ping toutes les 15 s : un proxy (Apache, Nginx) coupe souvent une connexion muette après 60 s. */
const DEFAULT_HEARTBEAT_MS = 15_000;

/**
 * Le corps d'une réponse SSE. Une classe à part pour que le kernel la reconnaisse
 * (instanceof) et ferme proprement les flux encore ouverts quand il s'arrête.
 */
export class EventStream extends PassThrough {
    /** Termine le flux : le client reçoit la fin de la réponse (et EventSource se reconnectera). */
    close(): void {
        if (!this.writableEnded) this.end();
    }
}

/** Un nom ou un id sur une seule ligne : un « \n » permettrait d'injecter un faux événement. */
function assertSingleLine(field: string, value: string): void {
    if (/[\r\n]/.test(value)) {
        throw new Error(`SSE ${field} must not contain a line break`);
    }
}

/**
 * Transforme un événement en texte SSE. Les données sont écrites en JSON :
 * JSON.stringify n'écrit jamais de vrai retour à la ligne (il écrit « \n » en deux caractères),
 * donc une seule ligne `data:` suffit, même pour un commentaire sur plusieurs lignes.
 */
export function formatEvent({ event, data, id }: ServerEvent): string {
    let text = "";
    if (id !== undefined) {
        assertSingleLine("id", id);
        text += `id: ${id}\n`;
    }
    if (event !== undefined) {
        assertSingleLine("event", event);
        text += `event: ${event}\n`;
    }
    return `${text}data: ${JSON.stringify(data) ?? "null"}\n\n`;
}

/**
 * Une réponse au format Server-Sent Events, comme json() ou html() pour les autres formats.
 * Le contrôleur n'écrit aucun en-tête : sse() les pose (§ 4.1).
 *
 *   return sse((channel) => {
 *       const unsubscribe = hub.subscribe(room, (event) => channel.send(event));
 *       return unsubscribe;          // appelé quand le lecteur ferme l'onglet
 *   });
 *
 * - le flux reste ouvert tant que personne ne le ferme ;
 * - un ping régulier garde la connexion vivante derrière un proxy ; son minuteur est
 *   arrêté à la fermeture (aucune minuterie oubliée) ;
 * - quand le client part, la fonction de nettoyage est appelée une fois.
 */
export function sse(open: EventStreamOpener, options: SseOptions = {}): HttpResponse {
    const stream = new EventStream();
    const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

    const channel: EventChannel = {
        send(event) {
            if (stream.writableEnded || stream.destroyed) return false;
            stream.write(formatEvent(event));
            return true;
        },
        close() {
            stream.close();
        },
        get closed() {
            return stream.writableEnded || stream.destroyed;
        },
    };

    // Premier message : un commentaire, pour que le client reçoive les en-têtes tout de suite
    // (EventSource ne déclenche onopen qu'à ce moment-là).
    stream.write(": connected\n\n");

    // Avant le minuteur : si open() lève une erreur (500), aucun minuteur n'a été lancé pour rien.
    const cleanup = open(channel);

    const heartbeat =
        heartbeatMs > 0
            ? setInterval(() => {
                  // Entre close() et l'événement « close », le flux est fini mais pas encore fermé.
                  if (!channel.closed) stream.write(": ping\n\n");
              }, heartbeatMs)
            : undefined;
    // Le ping ne doit pas, à lui seul, empêcher le processus de s'arrêter.
    heartbeat?.unref();

    // « close » arrive dans tous les cas : fin normale, client parti (pipeline détruit le flux), arrêt du kernel.
    stream.once("close", () => {
        clearInterval(heartbeat);
        cleanup?.();
    });

    return {
        status: 200,
        headers: {
            "content-type": "text/event-stream; charset=utf-8",
            // Chaque événement doit partir tout de suite : ni cache, ni transformation par un proxy.
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            // Demande aux proxys (Nginx et compatibles) de ne pas garder les morceaux en mémoire.
            "x-accel-buffering": "no",
        },
        body: stream,
    };
}
