import {
  from,
  NotFoundError,
  UnauthorizedError,
  v,
  websocket,
  type Controller,
  type Middleware,
  type Rooms,
} from "@carnet/framework";
import { parseId } from "./ownership.js";

/**
 * BON-02 : discussion en direct sur un carnet, et nombre de lecteurs connectés (§ 4.2).
 *
 *   ws://…/v1/journeys/{journeyId}/live?token=<jeton>
 *
 * Le client envoie   { "text": "Superbe photo !" }
 * Tous les lecteurs du carnet reçoivent :
 *   { "type": "message", "author": { "id": 3, "displayName": "Léna" }, "text": "…", "sentAt": "…" }
 *   { "type": "presence", "readers": 2 }          à chaque arrivée ou départ
 * L'expéditeur seul reçoit, si son message est invalide :
 *   { "type": "error", "error": { "code": "VALIDATION_FAILED", "details": [...] } }
 */

/** Les clés de ctx.state remplies par canJoinJourney, lues par le contrôleur. */
const JOURNEY_ID = "live.journeyId";
const DISPLAY_NAME = "live.displayName";

const journeyRow = v.object({
  id: v.number(),
  author_id: v.number(),
  visibility: v.string(),
});
const nameRow = v.object({ display_name: v.string() });

/** Un message du client : du texte brut, comme un commentaire (§ 3.2). */
const incomingMessage = v.object({
  text: v.string({ trim: true, min: 1, max: 500 }),
});

/**
 * Middleware de la route : vérifié AVANT la poignée de main, donc refusé par une vraie
 * réponse HTTP au format d'erreur unique.
 * - carnet inexistant, identifiant illisible, ou carnet privé d'une autre personne → 404
 *   (même règle que la lecture d'un carnet : on ne révèle pas qu'il existe) ;
 * - sinon, range l'id du carnet et le nom de la personne dans ctx.state pour le contrôleur.
 */
export const canJoinJourney: Middleware = async (ctx, next) => {
  if (ctx.user === null) throw new UnauthorizedError("Authentication required");
  const userId = Number(ctx.user.id);

  const journeyId = parseId(ctx.params["journeyId"]);
  const journey =
    journeyId === null
      ? null
      : await from("journeys")
          .select("id", "author_id", "visibility")
          .where("id", "=", journeyId)
          .first(ctx.db, journeyRow);
  if (
    journey === null ||
    (journey.visibility !== "public" && journey.author_id !== userId)
  ) {
    throw new NotFoundError("Journey not found");
  }

  const reader = await from("users")
    .select("display_name")
    .where("id", "=", userId)
    .first(ctx.db, nameRow);
  if (reader === null) throw new UnauthorizedError("Account not found");

  ctx.state.set(JOURNEY_ID, journey.id);
  ctx.state.set(DISPLAY_NAME, reader.display_name);
  return next();
};

/** JSON.parse sans exception : un texte qui n'est pas du JSON devient null, que le schéma refusera. */
function parseJson(raw: string): unknown {
  try {
    const value: unknown = JSON.parse(raw);
    return value;
  } catch {
    return null;
  }
}

/**
 * Le contrôleur WebSocket : une room par carnet (« journey:5 »).
 * Les abonnements (onMessage, onClose) sont faits tout de suite, sans await avant :
 * aucun message du client ne peut arriver avant qu'on l'écoute.
 */
export function liveJourney(rooms: Rooms): Controller<{ journeyId: string }> {
  return websocket<{ journeyId: string }>(({ user, state }, socket) => {
    const journeyId = state.get(JOURNEY_ID);
    const displayName = state.get(DISPLAY_NAME);
    // canJoinJourney est toujours passé avant : sinon c'est un bug de routes.ts (fermeture 1011).
    if (
      user === null ||
      typeof journeyId !== "number" ||
      typeof displayName !== "string"
    ) {
      throw new Error("liveJourney needs the canJoinJourney middleware");
    }
    const author = { id: Number(user.id), displayName };
    const room = `journey:${journeyId}`;
    const presence = (): void =>
      rooms.broadcast(
        room,
        JSON.stringify({ type: "presence", readers: rooms.size(room) }),
      );

    // join d'abord : la room retire la connexion à sa fermeture AVANT notre presence(),
    // donc le nombre envoyé au départ de quelqu'un est déjà le bon.
    rooms.join(room, socket);
    socket.onClose(presence);
    presence();

    socket.onMessage((raw) => {
      const message = incomingMessage.parse(parseJson(raw));
      if (!message.ok) {
        // Même forme qu'une 422 de l'API, envoyée seulement à l'expéditeur.
        socket.send(
          JSON.stringify({
            type: "error",
            error: { code: "VALIDATION_FAILED", details: message.errors },
          }),
        );
        return;
      }
      // Texte brut : le client l'affiche comme du texte (textContent), jamais comme du HTML.
      rooms.broadcast(
        room,
        JSON.stringify({
          type: "message",
          author,
          text: message.value.text,
          sentAt: new Date().toISOString(),
        }),
      );
    });
  });
}
