import { createHash } from "node:crypto";

/**
 * Les trames WebSocket (RFC 6455), écrites à la main : Node ne fournit pas de serveur WebSocket.
 *
 * Une trame, octet par octet :
 *
 *   octet 0 : FIN (1 bit) · 3 bits réservés (toujours 0) · opcode (4 bits : 1 texte, 8 fermeture…)
 *   octet 1 : MASK (1 bit) · longueur (7 bits)
 *             longueur 126 → la vraie longueur est sur les 2 octets suivants
 *             longueur 127 → la vraie longueur est sur les 8 octets suivants
 *   puis, si MASK = 1 : la clé de masquage (4 octets)
 *   puis le contenu (payload)
 *
 * Le client masque toujours ses trames (octet XOR clé[i % 4]) ; le serveur ne masque jamais les siennes.
 */

/** Le GUID fixé par la RFC 6455 (§ 1.3) : le même pour tous les serveurs WebSocket du monde. */
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** Les types de trames utilisés. */
export const Opcode = {
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
} as const;

/** Les opcodes connus ; tout autre (3 à 7, B à F) est une erreur de protocole. */
const KNOWN: ReadonlySet<number> = new Set(Object.values(Opcode));

/** Une trame reçue, déjà démasquée. */
export interface Frame {
  readonly opcode: number;
  readonly payload: Buffer;
}

/** Une trame refusée : le code de fermeture à renvoyer au client (RFC 6455 § 7.4.1). */
export interface ProtocolFailure {
  readonly code: number;
  readonly reason: string;
}

/**
 * La réponse à la poignée de main : SHA-1 de la clé du client + GUID, en base64 (§ 4.2.2).
 * Elle prouve au client que le serveur parle vraiment WebSocket.
 */
export function acceptKey(key: string): string {
  return createHash("sha1")
    .update(key + GUID)
    .digest("base64");
}

/** Une trame serveur → client : FIN = 1 (message en un seul morceau), jamais masquée. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header.writeUInt8(length, 1);
  } else if (length < 65_536) {
    header = Buffer.alloc(4);
    header.writeUInt8(126, 1);
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header.writeUInt8(127, 1);
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header.writeUInt8(0x80 | opcode, 0);
  return Buffer.concat([header, payload]);
}

/**
 * Découpe le flux TCP en trames. TCP ne respecte pas les frontières des trames :
 * un morceau reçu peut contenir une demi-trame, ou trois trames d'un coup.
 * Le décodeur garde donc ce qui n'est pas encore complet pour le morceau suivant.
 *
 * Il ne lève jamais d'exception : une trame invalide est rendue comme `failure`,
 * avec le code de fermeture à envoyer.
 */
export class FrameDecoder {
  readonly #maxPayload: number;
  #buffer: Buffer = Buffer.alloc(0);

  /** `maxPayload` : taille maximale d'un message, en octets (au-delà : fermeture 1009). */
  constructor(maxPayload: number) {
    this.#maxPayload = maxPayload;
  }

  /** Ajoute un morceau reçu ; rend les trames complètes, et l'erreur qui arrête la lecture s'il y en a une. */
  push(chunk: Buffer): { frames: Frame[]; failure: ProtocolFailure | null } {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const frames: Frame[] = [];
    for (;;) {
      const next = this.#next();
      if (next === null) return { frames, failure: null };
      if ("code" in next) return { frames, failure: next };
      frames.push(next);
    }
  }

  /** La prochaine trame complète, une erreur, ou null s'il manque encore des octets. */
  #next(): Frame | ProtocolFailure | null {
    const buffer = this.#buffer;
    if (buffer.length < 2) return null;

    const first = buffer.readUInt8(0);
    const second = buffer.readUInt8(1);
    const opcode = first & 0x0f;

    if ((first & 0x70) !== 0)
      return { code: 1002, reason: "Reserved bits must be 0" };
    // Simplification assumée : un message découpé en plusieurs trames (FIN = 0, ou trame
    // de continuation, opcode 0) est refusé. Les navigateurs envoient un message court en une trame.
    if ((first & 0x80) === 0 || opcode === 0x0)
      return { code: 1003, reason: "Fragmented messages are not supported" };
    if (!KNOWN.has(opcode)) return { code: 1002, reason: "Unknown opcode" };
    // § 5.3 : un client DOIT masquer ses trames.
    if ((second & 0x80) === 0)
      return { code: 1002, reason: "Client frames must be masked" };

    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return null;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return null;
      // Number() d'une valeur énorme reste énorme : le test de taille juste après la refuse.
      length = Number(buffer.readBigUInt64BE(2));
      offset = 10;
    }
    // § 5.5 : une trame de contrôle (fermeture, ping, pong) tient en 125 octets.
    if (opcode >= 0x8 && length > 125)
      return { code: 1002, reason: "Control frame too long" };
    if (length > this.#maxPayload)
      return { code: 1009, reason: "Message too big" };

    const start = offset + 4;
    if (buffer.length < start + length) return null;

    const mask = buffer.subarray(offset, start);
    const payload = Buffer.alloc(length);
    for (let i = 0; i < length; i++) {
      payload.writeUInt8(
        buffer.readUInt8(start + i) ^ mask.readUInt8(i % 4),
        i,
      );
    }
    this.#buffer = buffer.subarray(start + length);
    return { opcode, payload };
  }
}
