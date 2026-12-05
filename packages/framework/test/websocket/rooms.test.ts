import { describe, expect, it } from "vitest";
import { createRooms, type RoomMember } from "../../src/websocket/rooms.ts";

/** Un faux membre : garde ce qu'il reçoit, et se ferme à la demande. */
function member(): RoomMember & { received: string[]; close(): void } {
  const listeners: ((code: number) => void)[] = [];
  const received: string[] = [];
  return {
    received,
    send(text) {
      received.push(text);
    },
    onClose(listener) {
      listeners.push(listener);
    },
    close() {
      for (const listener of listeners) listener(1000);
    },
  };
}

describe("createRooms", () => {
  it("diffuse à tous les membres d'une room, et seulement à eux", () => {
    const rooms = createRooms();
    const a = member();
    const b = member();
    const other = member();
    rooms.join("journey:1", a);
    rooms.join("journey:1", b);
    rooms.join("journey:2", other);

    rooms.broadcast("journey:1", "hello");

    expect(a.received).toEqual(["hello"]);
    expect(b.received).toEqual(["hello"]);
    expect(other.received).toEqual([]);
    expect(rooms.size("journey:1")).toBe(2);
  });

  it("un membre fermé quitte la room ; la room vide disparaît", () => {
    const rooms = createRooms();
    const a = member();
    const b = member();
    rooms.join("r", a);
    rooms.join("r", b);

    a.close();
    expect(rooms.size("r")).toBe(1);
    rooms.broadcast("r", "x");
    expect(a.received).toEqual([]);

    b.close();
    expect(rooms.size("r")).toBe(0);
  });

  it("room inconnue : taille 0, diffusion sans effet", () => {
    const rooms = createRooms();
    expect(rooms.size("nope")).toBe(0);
    expect(() => rooms.broadcast("nope", "x")).not.toThrow();
  });
});
