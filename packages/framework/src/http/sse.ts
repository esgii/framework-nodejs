import { PassThrough } from "node:stream";
import type { HttpResponse } from "../types.ts";

export interface ServerEvent {
    readonly event?: string;
    readonly data: unknown;
    readonly id?: string;
}

export interface EventChannel {
    send(event: ServerEvent): boolean;
    close(): void;
    readonly closed: boolean;
}

export type EventStreamOpener = (channel: EventChannel) => (() => void) | void;

export interface SseOptions {
    readonly heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 15_000;

/**
 * Corps d'une réponse SSE, reconnu par le kernel pour fermer les flux encore ouverts à l'arrêt.
 * Utilisée par : sse (http/sse.ts), track et stop (core/kernel.ts).
 */
export class EventStream extends PassThrough {
    close(): void {
        if (!this.writableEnded) this.end();
    }
}

/**
 * Refuse un nom ou un id d'événement qui contient un retour à la ligne.
 * Utilisée par : formatEvent (http/sse.ts).
 */
function assertSingleLine(field: string, value: string): void {
    if (/[\r\n]/.test(value)) {
        throw new Error(`SSE ${field} must not contain a line break`);
    }
}

/**
 * Transforme un événement en texte au format SSE (id, event, data en JSON).
 * Utilisée par : sse (http/sse.ts).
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
 * Crée une réponse Server-Sent Events : pose les en-têtes, envoie un ping régulier et appelle le nettoyage à la fermeture.
 * Utilisée par : streamJourneyActivity (apps/api/src/controllers/comments.ts).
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

    stream.write(": connected\n\n");

    const cleanup = open(channel);

    const heartbeat =
        heartbeatMs > 0
            ? setInterval(() => {
                  if (!channel.closed) stream.write(": ping\n\n");
              }, heartbeatMs)
            : undefined;
    heartbeat?.unref();

    stream.once("close", () => {
        clearInterval(heartbeat);
        cleanup?.();
    });

    return {
        status: 200,
        headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
        },
        body: stream,
    };
}
