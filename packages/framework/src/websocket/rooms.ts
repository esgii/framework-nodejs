export interface RoomMember {
  send(text: string): void;
  onClose(listener: (code: number) => void): void;
}

export interface Rooms {
  join(room: string, member: RoomMember): void;
  broadcast(room: string, text: string): void;
  size(room: string): number;
}

/**
 * Crée un ensemble de rooms WebSocket : rejoindre une room, y diffuser un message, compter ses membres.
 * Utilisée par : registerRoutes (apps/api/src/routes.ts).
 */
export function createRooms(): Rooms {
  const rooms = new Map<string, Set<RoomMember>>();

  return {
    join(room, member) {
      const members = rooms.get(room) ?? new Set<RoomMember>();
      rooms.set(room, members);
      members.add(member);
      member.onClose(() => {
        members.delete(member);
        if (members.size === 0) rooms.delete(room);
      });
    },

    broadcast(room, text) {
      for (const member of rooms.get(room) ?? []) member.send(text);
    },

    size(room) {
      return rooms.get(room)?.size ?? 0;
    },
  };
}
