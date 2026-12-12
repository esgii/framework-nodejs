import type { Duplex } from "node:stream";
import { encodeFrame, FrameDecoder, Opcode, type Frame } from "./frame.ts";

export type MessageListener = (text: string) => void | Promise<void>;
export type CloseListener = (code: number) => void;

/**
 * Connexion WebSocket ouverte après la poignée de main : reçoit et envoie des messages texte, et gère la fermeture.
 * Utilisée par : handleUpgrade (core/kernel.ts).
 */
export class WebSocketConnection {
  readonly #socket: Duplex;
  readonly #decoder: FrameDecoder;
  readonly #messageListeners: MessageListener[] = [];
  readonly #closeListeners: CloseListener[] = [];
  readonly #onError: (error: unknown) => void;
  #open = true;

  constructor(
    socket: Duplex,
    head: Buffer,
    maxPayload: number,
    onError: (error: unknown) => void,
  ) {
    this.#socket = socket;
    this.#decoder = new FrameDecoder(maxPayload);
    this.#onError = onError;

    socket.on("data", (chunk: Buffer) => this.#receive(chunk));
    const lost = (): void => this.#finish(1006);
    socket.on("close", lost);
    socket.on("error", lost);
    queueMicrotask(() => this.#receive(head));
  }

  get open(): boolean {
    return this.#open;
  }

  onMessage(listener: MessageListener): void {
    this.#messageListeners.push(listener);
  }

  onClose(listener: CloseListener): void {
    this.#closeListeners.push(listener);
  }

  send(text: string): void {
    this.#write(Opcode.text, Buffer.from(text));
  }

  close(code = 1000, reason = ""): void {
    if (!this.#open) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.#socket.end(encodeFrame(Opcode.close, payload));
    this.#finish(code);
  }

/**
 * Envoie une trame si la connexion est encore ouverte.
 * Utilisée par : WebSocketConnection.send, WebSocketConnection.#handle (websocket/connection.ts).
 */
  #write(opcode: number, payload: Buffer): void {
    if (!this.#open) return;
    this.#socket.write(encodeFrame(opcode, payload));
  }

/**
 * Découpe les octets reçus en trames et les traite, ou ferme la connexion sur une erreur de protocole.
 * Utilisée par : l'écouteur « data » du constructeur de WebSocketConnection (websocket/connection.ts).
 */
  #receive(chunk: Buffer): void {
    const { frames, failure } = this.#decoder.push(chunk);
    for (const frame of frames) this.#handle(frame);
    if (failure !== null) this.close(failure.code, failure.reason);
  }

/**
 * Traite une trame : message texte, ping, pong ou fermeture (les trames binaires sont refusées).
 * Utilisée par : WebSocketConnection.#receive (websocket/connection.ts).
 */
  #handle(frame: Frame): void {
    switch (frame.opcode) {
      case Opcode.text:
        void this.#dispatch(frame.payload.toString("utf8"));
        return;
      case Opcode.ping:
        this.#write(Opcode.pong, frame.payload);
        return;
      case Opcode.pong:
        return;
      case Opcode.close:
        this.close(
          frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000,
        );
        return;
      default:
        this.close(1003, "Only text messages are supported");
    }
  }

/**
 * Donne un message aux écouteurs, et ferme la connexion (1011) si l'un d'eux plante.
 * Utilisée par : WebSocketConnection.#handle (websocket/connection.ts).
 */
  async #dispatch(text: string): Promise<void> {
    try {
      for (const listener of this.#messageListeners) await listener(text);
    } catch (error: unknown) {
      this.#onError(error);
      this.close(1011, "Internal error");
    }
  }

/**
 * Passe la connexion à l'état fermé et prévient les écouteurs, une seule fois.
 * Utilisée par : WebSocketConnection.close, et la perte de la connexion (websocket/connection.ts).
 */
  #finish(code: number): void {
    if (!this.#open) return;
    this.#open = false;
    for (const listener of this.#closeListeners) listener(code);
  }
}
