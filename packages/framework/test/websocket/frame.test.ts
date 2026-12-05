import { describe, expect, it } from "vitest";
import {
  acceptKey,
  encodeFrame,
  FrameDecoder,
  Opcode,
} from "../../src/websocket/frame.ts";
import { clientFrame } from "./client-frame.ts";

const text = (value: string): Buffer => Buffer.from(value);

describe("acceptKey", () => {
  it("calcule la réponse de l'exemple de la RFC 6455 (§ 1.3)", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
      "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
    );
  });
});

describe("encodeFrame", () => {
  it("message court : longueur sur 7 bits, FIN = 1, pas de masque", () => {
    const frame = encodeFrame(Opcode.text, text("hi"));
    expect([...frame]).toEqual([0x81, 2, 0x68, 0x69]);
  });

  it("de 126 à 65 535 octets : longueur sur 16 bits", () => {
    const frame = encodeFrame(Opcode.text, Buffer.alloc(300));
    expect(frame.readUInt8(1)).toBe(126);
    expect(frame.readUInt16BE(2)).toBe(300);
    expect(frame.length).toBe(4 + 300);
  });

  it("65 536 octets et plus : longueur sur 64 bits", () => {
    const frame = encodeFrame(Opcode.binary, Buffer.alloc(70_000));
    expect(frame.readUInt8(0)).toBe(0x82);
    expect(frame.readUInt8(1)).toBe(127);
    expect(frame.readBigUInt64BE(2)).toBe(70_000n);
    expect(frame.length).toBe(10 + 70_000);
  });
});

describe("FrameDecoder", () => {
  it("démasque une trame texte", () => {
    const { frames, failure } = new FrameDecoder(1000).push(
      clientFrame(Opcode.text, text("bonjour")),
    );
    expect(failure).toBe(null);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.opcode).toBe(Opcode.text);
    expect(frames[0]?.payload.toString()).toBe("bonjour");
  });

  it("rend plusieurs trames arrivées dans le même morceau", () => {
    const chunk = Buffer.concat([
      clientFrame(Opcode.text, text("a")),
      clientFrame(Opcode.ping, text("b")),
    ]);
    const { frames } = new FrameDecoder(1000).push(chunk);
    expect(frames.map((f) => [f.opcode, f.payload.toString()])).toEqual([
      [Opcode.text, "a"],
      [Opcode.ping, "b"],
    ]);
  });

  it("attend la suite d'une trame coupée en plusieurs morceaux, octet par octet", () => {
    const decoder = new FrameDecoder(1000);
    const frame = clientFrame(Opcode.text, text("découpé"));
    for (let i = 0; i < frame.length - 1; i++) {
      expect(decoder.push(frame.subarray(i, i + 1)).frames).toEqual([]);
    }
    expect(
      decoder
        .push(frame.subarray(frame.length - 1))
        .frames[0]?.payload.toString(),
    ).toBe("découpé");
  });

  it("longueur sur 16 bits : attend les 2 octets de longueur, puis lit la trame", () => {
    const decoder = new FrameDecoder(1000);
    const frame = clientFrame(Opcode.text, Buffer.alloc(200, 0x61));
    expect(decoder.push(frame.subarray(0, 3)).frames).toEqual([]);
    expect(decoder.push(frame.subarray(3)).frames[0]?.payload.length).toBe(200);
  });

  it("longueur sur 64 bits : attend les 8 octets de longueur, puis lit la trame", () => {
    const decoder = new FrameDecoder(1000);
    const frame = clientFrame(Opcode.text, text("long"), { lengthMode: "64" });
    expect(decoder.push(frame.subarray(0, 9)).frames).toEqual([]);
    expect(decoder.push(frame.subarray(9)).frames[0]?.payload.toString()).toBe(
      "long",
    );
  });

  it("bits réservés non nuls → 1002", () => {
    const { failure } = new FrameDecoder(1000).push(
      clientFrame(Opcode.text, text("x"), { rsv: 0x40 }),
    );
    expect(failure).toEqual({ code: 1002, reason: "Reserved bits must be 0" });
  });

  it("message fragmenté (FIN = 0) → 1003", () => {
    const { failure } = new FrameDecoder(1000).push(
      clientFrame(Opcode.text, text("x"), { fin: false }),
    );
    expect(failure?.code).toBe(1003);
  });

  it("trame de continuation (opcode 0) → 1003", () => {
    const { failure } = new FrameDecoder(1000).push(
      clientFrame(0x0, text("x")),
    );
    expect(failure?.code).toBe(1003);
  });

  it("opcode inconnu → 1002", () => {
    const { failure } = new FrameDecoder(1000).push(
      clientFrame(0x3, text("x")),
    );
    expect(failure).toEqual({ code: 1002, reason: "Unknown opcode" });
  });

  it("trame client non masquée → 1002 (§ 5.3)", () => {
    const { failure } = new FrameDecoder(1000).push(
      clientFrame(Opcode.text, text("x"), { masked: false }),
    );
    expect(failure).toEqual({
      code: 1002,
      reason: "Client frames must be masked",
    });
  });

  it("trame de contrôle de plus de 125 octets → 1002", () => {
    const { failure } = new FrameDecoder(1000).push(
      clientFrame(Opcode.ping, Buffer.alloc(126)),
    );
    expect(failure).toEqual({ code: 1002, reason: "Control frame too long" });
  });

  it("message plus gros que la limite → 1009, sans attendre la fin du message", () => {
    const frame = clientFrame(Opcode.text, Buffer.alloc(200));
    const { failure } = new FrameDecoder(100).push(frame.subarray(0, 10));
    expect(failure).toEqual({ code: 1009, reason: "Message too big" });
  });

  it("rend les trames valides reçues avant une trame invalide", () => {
    const chunk = Buffer.concat([
      clientFrame(Opcode.text, text("ok")),
      clientFrame(0x3, text("x")),
    ]);
    const { frames, failure } = new FrameDecoder(1000).push(chunk);
    expect(frames).toHaveLength(1);
    expect(failure?.code).toBe(1002);
  });
});
