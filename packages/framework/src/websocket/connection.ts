import type { Duplex } from "node:stream";
import { encodeFrame, FrameDecoder, Opcode, type Frame } from "./frame.ts";

/** Appelée à chaque message texte reçu. Peut être async : une erreur ferme la connexion (1011). */
export type MessageListener = (text: string) => void | Promise<void>;
/** Appelée une seule fois, à la fermeture, avec le code de fermeture. */
export type CloseListener = (code: number) => void;

/**
 * Une connexion WebSocket ouverte, après la poignée de main (§ 4.2).
 * C'est ce que reçoit le contrôleur d'une route WebSocket :
 *
 *   socket.onMessage((text) => { ... });
 *   socket.send("bonjour");
 *   socket.onClose((code) => { ... });
 *   socket.close();
 *
 * Gérés ici, sans rien demander au contrôleur :
 * - ping → pong automatique (§ 5.5.2) ;
 * - trame de fermeture du client → on répond par une fermeture avec le même code (§ 5.5.1) ;
 * - trame invalide (non masquée, trop grosse, binaire, fragmentée) → fermeture avec le bon code ;
 * - coupure brutale (onglet fermé, réseau perdu) → onClose(1006).
 */
export class WebSocketConnection {
  readonly #socket: Duplex;
  readonly #decoder: FrameDecoder;
  readonly #messageListeners: MessageListener[] = [];
  readonly #closeListeners: CloseListener[] = [];
  readonly #onError: (error: unknown) => void;
  #open = true;

  /**
   * @param socket la connexion TCP, après l'envoi du « 101 Switching Protocols »
   * @param head les octets déjà reçus avec la requête de poignée de main (souvent vide)
   * @param maxPayload taille maximale d'un message, en octets
   * @param onError où écrire l'erreur d'un écouteur qui plante (console.error par le kernel)
   */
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
    // Coupure sans trame de fermeture : code 1006 (§ 7.1.5). Une erreur réseau est suivie
    // d'une fermeture du socket : les deux cas finissent au même endroit.
    const lost = (): void => this.#finish(1006);
    socket.on("close", lost);
    socket.on("error", lost);
    // Un message arrivé avec la poignée de main est lu juste après : le contrôleur a d'abord
    // le temps de s'abonner avec onMessage (abonnez-vous avant tout await dans le contrôleur).
    queueMicrotask(() => this.#receive(head));
  }

  /** true tant que la connexion n'est pas fermée. */
  get open(): boolean {
    return this.#open;
  }

  onMessage(listener: MessageListener): void {
    this.#messageListeners.push(listener);
  }

  onClose(listener: CloseListener): void {
    this.#closeListeners.push(listener);
  }

  /** Envoie un message texte. Sans effet si la connexion est déjà fermée. */
  send(text: string): void {
    this.#write(Opcode.text, Buffer.from(text));
  }

  /**
   * Ferme proprement : envoie la trame de fermeture (code + raison), puis ferme le TCP.
   * Codes courants : 1000 normal, 1001 le serveur s'arrête, 1011 erreur interne.
   * Un second appel ne fait rien.
   */
  close(code = 1000, reason = ""): void {
    if (!this.#open) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.#socket.end(encodeFrame(Opcode.close, payload));
    this.#finish(code);
  }

  #write(opcode: number, payload: Buffer): void {
    if (!this.#open) return;
    this.#socket.write(encodeFrame(opcode, payload));
  }

  #receive(chunk: Buffer): void {
    const { frames, failure } = this.#decoder.push(chunk);
    for (const frame of frames) this.#handle(frame);
    if (failure !== null) this.close(failure.code, failure.reason);
  }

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
        // On renvoie le code du client ; sans code (contenu vide) : 1000, fermeture normale.
        this.close(
          frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000,
        );
        return;
      default:
        // Seul cas restant : une trame binaire. Ce framework n'échange que du texte.
        this.close(1003, "Only text messages are supported");
    }
  }

  /** Donne le message aux écouteurs ; si l'un d'eux plante, l'erreur est notée et la connexion fermée. */
  async #dispatch(text: string): Promise<void> {
    try {
      for (const listener of this.#messageListeners) await listener(text);
    } catch (error: unknown) {
      this.#onError(error);
      this.close(1011, "Internal error");
    }
  }

  /** Passe à l'état fermé et prévient les écouteurs, une seule fois. */
  #finish(code: number): void {
    if (!this.#open) return;
    this.#open = false;
    for (const listener of this.#closeListeners) listener(code);
  }
}
