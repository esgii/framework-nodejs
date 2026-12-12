import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const Opcode = {
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
} as const;

const KNOWN: ReadonlySet<number> = new Set(Object.values(Opcode));

export interface Frame {
  readonly opcode: number;
  readonly payload: Buffer;
}

export interface ProtocolFailure {
  readonly code: number;
  readonly reason: string;
}

/**
 * Calcule la clé Sec-WebSocket-Accept à partir de la clé du client (SHA-1 + GUID, en base64).
 * Utilisée par : writeHandshake (websocket/upgrade.ts).
 */
export function acceptKey(key: string): string {
  return createHash("sha1")
    .update(key + GUID)
    .digest("base64");
}

/**
 * Encode une trame serveur → client, en un seul morceau et sans masque.
 * Utilisée par : WebSocketConnection.close, WebSocketConnection.#write (websocket/connection.ts).
 */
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
 * Découpe le flux TCP en trames WebSocket complètes, même quand elles arrivent en morceaux.
 * Utilisée par : WebSocketConnection (websocket/connection.ts).
 */
export class FrameDecoder {
  readonly #maxPayload: number;
  #buffer: Buffer = Buffer.alloc(0);

  constructor(maxPayload: number) {
    this.#maxPayload = maxPayload;
  }

/**
 * Ajoute un morceau reçu et renvoie les trames complètes, plus l'éventuelle erreur de protocole.
 * Utilisée par : WebSocketConnection.#receive (websocket/connection.ts).
 */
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

/**
 * Lit la prochaine trame complète, une erreur, ou null s'il manque encore des octets.
 * Utilisée par : FrameDecoder.push (websocket/frame.ts).
 */
  #next(): Frame | ProtocolFailure | null {
    const buffer = this.#buffer;
    if (buffer.length < 2) return null;

    const first = buffer.readUInt8(0);
    const second = buffer.readUInt8(1);
    const opcode = first & 0x0f;

    if ((first & 0x70) !== 0)
      return { code: 1002, reason: "Reserved bits must be 0" };
    if ((first & 0x80) === 0 || opcode === 0x0)
      return { code: 1003, reason: "Fragmented messages are not supported" };
    if (!KNOWN.has(opcode)) return { code: 1002, reason: "Unknown opcode" };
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
      length = Number(buffer.readBigUInt64BE(2));
      offset = 10;
    }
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
