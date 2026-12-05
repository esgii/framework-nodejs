import { duplexPair, type Duplex } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { WebSocketConnection } from "../../src/websocket/connection.ts";
import { Opcode } from "../../src/websocket/frame.ts";
import { clientFrame } from "./client-frame.ts";

/**
 * Une connexion branchée sur un faux réseau : `client` est l'autre bout du tuyau.
 * Ce que le serveur écrit arrive dans `received` ; `codes` reçoit les codes de onClose.
 */
function connect(head: Buffer = Buffer.alloc(0), maxPayload = 1000) {
  const [server, client]: [Duplex, Duplex] = duplexPair();
  const received: Buffer[] = [];
  client.on("data", (chunk: Buffer) => received.push(chunk));
  const errors: unknown[] = [];
  const connection = new WebSocketConnection(
    server,
    head,
    maxPayload,
    (error) => errors.push(error),
  );
  const codes: number[] = [];
  connection.onClose((code) => codes.push(code));
  return { server, client, connection, received, codes, errors };
}

/** Tout ce que le serveur a écrit, en un seul Buffer. */
const all = (chunks: Buffer[]): Buffer => Buffer.concat(chunks);

/** La trame de fermeture qu'un serveur envoie : 0x88, longueur, code sur 2 octets, raison. */
function closeFrame(code: number, reason = ""): Buffer {
  const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
  payload.writeUInt16BE(code, 0);
  payload.write(reason, 2);
  return Buffer.concat([Buffer.from([0x88, payload.length]), payload]);
}

describe("WebSocketConnection", () => {
  it("donne les messages texte aux écouteurs, dans l'ordre d'abonnement", async () => {
    const { client, connection } = connect();
    const seen: string[] = [];
    connection.onMessage((text) => {
      seen.push(`1:${text}`);
    });
    connection.onMessage(async (text) => {
      seen.push(`2:${text}`);
    });

    client.write(clientFrame(Opcode.text, Buffer.from("salut")));
    await tick();

    expect(seen).toEqual(["1:salut", "2:salut"]);
    expect(connection.open).toBe(true);
  });

  it("lit un message arrivé avec la poignée de main (head), après l'abonnement du contrôleur", async () => {
    const { connection } = connect(
      clientFrame(Opcode.text, Buffer.from("déjà là")),
    );
    const seen: string[] = [];
    // Abonnement juste après la création, comme le fait un contrôleur : rien n'est perdu.
    connection.onMessage((text) => {
      seen.push(text);
    });
    await tick();
    expect(seen).toEqual(["déjà là"]);
  });

  it("send écrit une trame texte non masquée", async () => {
    const { connection, received } = connect();
    connection.send("hi");
    await tick();
    expect([...all(received)]).toEqual([0x81, 2, 0x68, 0x69]);
  });

  it("répond pong à un ping, avec le même contenu, et ignore un pong", async () => {
    const { client, received } = connect();
    client.write(clientFrame(Opcode.ping, Buffer.from("p")));
    client.write(clientFrame(Opcode.pong, Buffer.from("ignoré")));
    await tick();
    expect([...all(received)]).toEqual([0x8a, 1, 0x70]);
  });

  it("close() sans argument : trame 1000, onClose(1000) une seule fois, puis plus rien n'est envoyé", async () => {
    const { connection, received, codes } = connect();
    connection.close();
    connection.close(1011);
    connection.send("trop tard");
    await tick();
    expect(all(received)).toEqual(closeFrame(1000));
    expect(codes).toEqual([1000]);
    expect(connection.open).toBe(false);
  });

  it("renvoie le code de fermeture du client", async () => {
    const { client, received, codes } = connect();
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(4000, 0);
    client.write(clientFrame(Opcode.close, payload));
    await tick();
    expect(all(received)).toEqual(closeFrame(4000));
    expect(codes).toEqual([4000]);
  });

  it("fermeture du client sans code : répond 1000", async () => {
    const { client, codes } = connect();
    client.write(clientFrame(Opcode.close, Buffer.alloc(0)));
    await tick();
    expect(codes).toEqual([1000]);
  });

  it("trame binaire → fermeture 1003", async () => {
    const { client, received, codes } = connect();
    client.write(clientFrame(Opcode.binary, Buffer.from([1, 2])));
    await tick();
    expect(all(received)).toEqual(
      closeFrame(1003, "Only text messages are supported"),
    );
    expect(codes).toEqual([1003]);
  });

  it("trame invalide → fermeture avec le code du décodeur (ici 1009, trop gros)", async () => {
    const { client, codes } = connect(Buffer.alloc(0), 10);
    client.write(clientFrame(Opcode.text, Buffer.alloc(50)));
    await tick();
    expect(codes).toEqual([1009]);
  });

  it("un écouteur qui plante : erreur transmise, fermeture 1011", async () => {
    const { client, connection, codes, errors } = connect();
    const boom = new Error("boom");
    connection.onMessage(() => {
      throw boom;
    });
    client.write(clientFrame(Opcode.text, Buffer.from("x")));
    await tick();
    expect(errors).toEqual([boom]);
    expect(codes).toEqual([1011]);
  });

  it("coupure brutale du réseau → onClose(1006)", async () => {
    const { server, codes } = connect();
    server.destroy();
    await tick();
    expect(codes).toEqual([1006]);
  });

  it("erreur réseau → onClose(1006), une seule fois malgré l'erreur puis la fermeture", async () => {
    const { server, codes } = connect();
    server.destroy(new Error("ECONNRESET"));
    await tick();
    expect(codes).toEqual([1006]);
  });

  it("après close(), la fermeture du socket ne rappelle pas onClose", async () => {
    const { server, connection, codes } = connect();
    connection.close(1001, "bye");
    server.destroy();
    await tick();
    expect(codes).toEqual([1001]);
  });

  it("onError reçoit une erreur venant d'un écouteur async", async () => {
    const spy = vi.fn();
    const [server, client] = duplexPair();
    const connection = new WebSocketConnection(
      server,
      Buffer.alloc(0),
      100,
      spy,
    );
    connection.onMessage(async () => {
      await Promise.resolve();
      throw new Error("async");
    });
    client.write(clientFrame(Opcode.text, Buffer.from("x")));
    await tick();
    await tick();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(connection.open).toBe(false);
  });
});
