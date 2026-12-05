// BON-01 : diffusion des événements par salles.
import { describe, expect, it, vi } from "vitest";
import { createEventHub } from "../../src/index.ts";

describe("createEventHub", () => {
    it("envoie un événement à tous les abonnés de la salle, et seulement à eux", () => {
        const hub = createEventHub<string>();
        const a = vi.fn();
        const b = vi.fn();
        const other = vi.fn();
        hub.subscribe("journey:1", a);
        hub.subscribe("journey:1", b);
        hub.subscribe("journey:2", other);

        expect(hub.publish("journey:1", "hello")).toBe(2);

        expect(a).toHaveBeenCalledWith("hello");
        expect(b).toHaveBeenCalledWith("hello");
        expect(other).not.toHaveBeenCalled();
    });

    it("publier dans une salle sans abonné ne fait rien", () => {
        expect(createEventHub<string>().publish("vide", "x")).toBe(0);
    });

    it("se désabonner arrête la réception, et une salle vide disparaît", () => {
        const hub = createEventHub<string>();
        const listener = vi.fn();
        const unsubscribe = hub.subscribe("journey:1", listener);
        expect(hub.size("journey:1")).toBe(1);

        unsubscribe();
        hub.publish("journey:1", "x");

        expect(listener).not.toHaveBeenCalled();
        expect(hub.size("journey:1")).toBe(0);
    });

    it("un ancien désabonnement rappelé ne vide pas la nouvelle salle du même nom", () => {
        const hub = createEventHub<string>();
        const unsubscribe = hub.subscribe("journey:1", vi.fn());
        unsubscribe();
        hub.subscribe("journey:1", vi.fn());

        unsubscribe();

        expect(hub.size("journey:1")).toBe(1);
    });

    it("garde la salle tant qu'il reste un abonné", () => {
        const hub = createEventHub<string>();
        const unsubscribe = hub.subscribe("journey:1", vi.fn());
        hub.subscribe("journey:1", vi.fn());

        unsubscribe();

        expect(hub.size("journey:1")).toBe(1);
    });

    it("un abonné qui se désabonne pendant la diffusion ne fait pas sauter le suivant", () => {
        const hub = createEventHub<string>();
        const second = vi.fn();
        const unsubscribe = hub.subscribe("journey:1", () => unsubscribe());
        hub.subscribe("journey:1", second);

        expect(hub.publish("journey:1", "x")).toBe(2);
        expect(second).toHaveBeenCalledWith("x");
    });
});
