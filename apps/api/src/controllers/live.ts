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

const JOURNEY_ID = "live.journeyId";
const DISPLAY_NAME = "live.displayName";

const journeyRow = v.object({
  id: v.number(),
  author_id: v.number(),
  visibility: v.string(),
});
const nameRow = v.object({ display_name: v.string() });

const incomingMessage = v.object({
  text: v.string({ trim: true, min: 1, max: 500 }),
});

/**
 * Middleware qui refuse (404) un carnet non lisible avant la connexion WebSocket, puis range l'id du carnet et le nom du lecteur dans ctx.state.
 * Utilisée par : la route GET /journeys/{journeyId}/live (routes.ts).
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

/**
 * Lit du JSON sans lever d'exception : null si le texte est invalide.
 * Utilisée par : liveJourney (controllers/live.ts).
 */
function parseJson(raw: string): unknown {
  try {
    const value: unknown = JSON.parse(raw);
    return value;
  } catch {
    return null;
  }
}

/**
 * Contrôleur WebSocket d'un carnet : discussion en direct et nombre de lecteurs connectés.
 * Utilisée par : la route GET /journeys/{journeyId}/live (routes.ts).
 */
export function liveJourney(rooms: Rooms): Controller<{ journeyId: string }> {
  return websocket<{ journeyId: string }>(({ user, state }, socket) => {
    const journeyId = state.get(JOURNEY_ID);
    const displayName = state.get(DISPLAY_NAME);
    if (
      user === null ||
      typeof journeyId !== "number" ||
      typeof displayName !== "string"
    ) {
      throw new Error("liveJourney needs the canJoinJourney middleware");
    }
    const author = { id: Number(user.id), displayName };
    const room = `journey:${journeyId}`;
    /**
     * Envoie à tous les lecteurs du carnet le nombre de lecteurs connectés.
     * Utilisée par : liveJourney (controllers/live.ts), à chaque arrivée et départ.
     */
    const presence = (): void =>
      rooms.broadcast(
        room,
        JSON.stringify({ type: "presence", readers: rooms.size(room) }),
      );

    rooms.join(room, socket);
    socket.onClose(presence);
    presence();

    socket.onMessage((raw) => {
      const message = incomingMessage.parse(parseJson(raw));
      if (!message.ok) {
        socket.send(
          JSON.stringify({
            type: "error",
            error: { code: "VALIDATION_FAILED", details: message.errors },
          }),
        );
        return;
      }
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
