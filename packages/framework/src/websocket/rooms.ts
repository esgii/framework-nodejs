/** Ce qu'une room a besoin de savoir d'une connexion (WebSocketConnection le fournit). */
export interface RoomMember {
  send(text: string): void;
  onClose(listener: (code: number) => void): void;
}

/** Des groupes de connexions, par nom : une room par carnet, par exemple « journey:3 ». */
export interface Rooms {
  /** Ajoute la connexion à la room. Elle en sort toute seule à sa fermeture. */
  join(room: string, member: RoomMember): void;
  /** Envoie le message à toutes les connexions de la room (l'expéditeur compris). */
  broadcast(room: string, text: string): void;
  /** Le nombre de connexions dans la room (0 si elle n'existe pas). */
  size(room: string): number;
}

/**
 * Crée un ensemble de rooms (BON-02, § 4.2 « rooms, diffusion »).
 *
 *   const rooms = createRooms();
 *   rooms.join(`journey:${id}`, socket);
 *   rooms.broadcast(`journey:${id}`, JSON.stringify({ type: "message", text }));
 *
 * Une room vide est supprimée : la mémoire ne grandit pas avec les carnets déjà visités.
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
