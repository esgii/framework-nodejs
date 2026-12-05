/**
 * Fabrique une trame comme l'envoie un client WebSocket (masquée, clé fixe 1 2 3 4),
 * avec des options pour fabriquer aussi des trames invalides. Partagé par les tests websocket.
 */
export interface FrameOptions {
  fin?: boolean;
  rsv?: number;
  masked?: boolean;
  /** Force l'encodage de la longueur : 7 bits, 16 bits (126) ou 64 bits (127). */
  lengthMode?: "short" | "16" | "64";
}

/** Une trame comme l'envoie un client : masquée, avec une clé fixe. */
export function clientFrame(
  opcode: number,
  payload: Buffer,
  options: FrameOptions = {},
): Buffer {
  const { fin = true, rsv = 0, masked = true } = options;
  const mode =
    options.lengthMode ??
    (payload.length < 126 ? "short" : payload.length < 65_536 ? "16" : "64");
  const first = Buffer.from([(fin ? 0x80 : 0) | rsv | opcode]);
  const maskBit = masked ? 0x80 : 0;
  let length: Buffer;
  if (mode === "short") {
    length = Buffer.from([maskBit | payload.length]);
  } else if (mode === "16") {
    length = Buffer.alloc(3);
    length.writeUInt8(maskBit | 126, 0);
    length.writeUInt16BE(payload.length, 1);
  } else {
    length = Buffer.alloc(9);
    length.writeUInt8(maskBit | 127, 0);
    length.writeBigUInt64BE(BigInt(payload.length), 1);
  }
  if (!masked) return Buffer.concat([first, length, payload]);
  const mask = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(payload.map((byte, i) => byte ^ (mask[i % 4] ?? 0)));
  return Buffer.concat([first, length, mask, body]);
}
