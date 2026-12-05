// BON-01 : Server-Sent Events, la brique du framework (§ 4.1).
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventStream, formatEvent, sse, type EventChannel } from "../../src/index.ts";

afterEach(() => {
    vi.useRealTimers();
});

/** Ouvre un flux et garde le canal ; `cleanup` est la fonction de nettoyage renvoyée par open(). */
function open(cleanup?: () => void, heartbeatMs?: number) {
    let channel: EventChannel | undefined;
    const response = sse((c) => {
        channel = c;
        return cleanup;
    }, heartbeatMs === undefined ? {} : { heartbeatMs });
    if (!(response.body instanceof EventStream) || channel === undefined) throw new Error("pas de flux");
    const body = response.body;
    const chunks: string[] = [];
    body.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
    return { response, body, channel, text: () => chunks.join("") };
}

/** Laisse passer les événements en attente du flux (data, end, close). */
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("formatEvent", () => {
    it("écrit id, event puis data en JSON, terminé par une ligne vide", () => {
        expect(formatEvent({ id: "4", event: "comment.created", data: { content: "Super" } })).toBe(
            'id: 4\nevent: comment.created\ndata: {"content":"Super"}\n\n',
        );
    });

    it("sans nom ni id : seulement data", () => {
        expect(formatEvent({ data: [1, 2] })).toBe("data: [1,2]\n\n");
    });

    it("un texte sur plusieurs lignes reste sur une seule ligne data (JSON écrit \\n)", () => {
        expect(formatEvent({ data: "ligne 1\nligne 2" })).toBe('data: "ligne 1\\nligne 2"\n\n');
    });

    it("undefined devient null : la ligne data n'est jamais vide", () => {
        expect(formatEvent({ data: undefined })).toBe("data: null\n\n");
    });

    it("refuse un nom ou un id avec un retour à la ligne (faux événement injecté)", () => {
        expect(() => formatEvent({ event: "a\ndata: piège", data: 1 })).toThrow("SSE event must not contain a line break");
        expect(() => formatEvent({ id: "1\r", data: 1 })).toThrow("SSE id must not contain a line break");
    });
});

describe("sse()", () => {
    it("pose les en-têtes du flux : le contrôleur n'en écrit aucun", () => {
        const { response, channel } = open();

        expect(response.status).toBe(200);
        expect(response.headers).toEqual({
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
        });
        channel.close();
    });

    it("commence par un commentaire, puis écrit chaque événement envoyé", async () => {
        const { channel, text } = open();

        expect(channel.send({ event: "hello", data: { n: 1 } })).toBe(true);
        await tick();

        expect(text()).toBe(': connected\n\nevent: hello\ndata: {"n":1}\n\n');
        channel.close();
    });

    it("close() termine le flux, appelle le nettoyage une fois, et les envois suivants sont perdus", async () => {
        const cleanup = vi.fn();
        const { body, channel } = open(cleanup);

        channel.close();
        channel.close();
        await tick();

        expect(body.readableEnded).toBe(true);
        expect(channel.closed).toBe(true);
        expect(channel.send({ data: "trop tard" })).toBe(false);
        expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it("un client qui part (flux détruit) déclenche le nettoyage", async () => {
        const cleanup = vi.fn();
        const { body, channel } = open(cleanup);

        body.destroy();
        await tick();

        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(channel.closed).toBe(true);
        expect(channel.send({ data: 1 })).toBe(false);
    });

    it("fonctionne sans fonction de nettoyage", async () => {
        const { body, channel } = open(undefined);

        channel.close();
        await tick();

        expect(body.destroyed).toBe(true);
    });

    it("envoie un ping à chaque intervalle, et arrête le minuteur à la fermeture", async () => {
        vi.useFakeTimers();
        const { channel, text } = open(undefined, 1000);

        vi.advanceTimersByTime(2500);
        await vi.runAllTicks();
        channel.close();
        await vi.advanceTimersByTimeAsync(0);

        expect(text()).toBe(": connected\n\n: ping\n\n: ping\n\n");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("pas de ping entre close() et la fermeture effective du flux", () => {
        vi.useFakeTimers();
        const response = sse((channel) => channel.close(), { heartbeatMs: 1000 });
        if (!(response.body instanceof EventStream)) throw new Error("pas de flux");
        const body = response.body;

        // Personne ne lit le flux : il est fini mais pas encore fermé, le minuteur tourne encore.
        expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
        expect(body.read()?.toString()).toBe(": connected\n\n");
    });

    it("heartbeatMs: 0 : aucun minuteur", () => {
        vi.useFakeTimers();
        const { channel } = open(undefined, 0);

        expect(vi.getTimerCount()).toBe(0);
        channel.close();
    });

    it("ping toutes les 15 s par défaut", () => {
        vi.useFakeTimers();
        const { channel } = open();

        expect(vi.getTimerCount()).toBe(1);
        channel.close();
    });

    it("si open() lève une erreur, elle remonte et aucun minuteur ne reste", () => {
        vi.useFakeTimers();

        expect(() =>
            sse(() => {
                throw new Error("boom");
            }),
        ).toThrow("boom");
        expect(vi.getTimerCount()).toBe(0);
    });
});
