import {
  authenticate,
  createRooms,
  requireRole,
  Route,
  serveUploads,
  type FrameworkConfig,
} from "@carnet/framework";
import { canJoinJourney, liveJourney } from "./controllers/live.js";
import {
  createCommentBody,
  loginBody,
  moveStepBody,
  registerBody,
  updateJourneyBody,
  updateProfileBody,
} from "./schemas.js";
import { login, register } from "./controllers/auth.js";
import {
  createJourney,
  deleteJourney,
  listJourneysV1,
  listJourneysV2,
  showJourneyV1,
  showJourneyV2,
  updateJourney,
} from "./controllers/journeys.js";
import { createStep, moveStep } from "./controllers/steps.js";
import { status } from "./controllers/status.js";
import {
  me,
  showAvatar,
  updateProfile,
  uploadAvatar,
} from "./controllers/users.js";
import { createComment, deleteComment, listJourneyComments, streamJourneyActivity } from "./comments/controllers.js";
import type { Activity } from "./activity.js";
import type { Metrics } from "./metrics.js";
import { listUsers } from "./controllers/admin.js";

/**
 * Déclare toutes les routes de l'app (v1 et v2), rangées par niveau d'accès : public, authentifié, admin.
 * Utilisée par : createApp (app.ts).
 */
export function registerRoutes(
  config: FrameworkConfig,
  metrics: Metrics,
  activity: Activity,
): void {
  const auth = authenticate(config.auth.jwtSecret);
  const rooms = createRooms();
  const optionalAuth = authenticate(config.auth.jwtSecret, { optional: true });

  Route.group({ name: "public." }, () => {
    Route.get("/status", status).name("status");
    Route.get("/metrics", metrics.show).name("metrics");

    Route.post("/auth/register", register, { body: registerBody }).name(
      "auth.register",
    );
    Route.post("/auth/login", login, { body: loginBody }).name("auth.login");
    Route.get("/users/{userId}/avatar", showAvatar(config.uploads)).name(
      "users.avatar",
    );
    Route.get("/files/{path*}", serveUploads(config.uploads)).name(
      "files.show",
    );

    Route.get("/journeys/{journeyId}/live", liveJourney(rooms), {
      middleware: [
        authenticate(config.auth.jwtSecret, { queryParam: "token" }),
        canJoinJourney,
      ],
    }).name("journeys.live");
    Route.get("/journeys", listJourneysV1, { middleware: [optionalAuth] }).name(
      "journeys.index",
    );
    Route.get("/journeys/{journeyId}", showJourneyV1, {
      middleware: [optionalAuth],
    }).name("journeys.show");
    Route.get("/journeys/{journeyId}/comments", listJourneyComments, {
      middleware: [optionalAuth],
    }).name("journeys.comments.index");
    Route.get("/journeys/{journeyId}/events", streamJourneyActivity(activity), {
      middleware: [optionalAuth],
    }).name("journeys.events");
  });

  Route.group({ middleware: [auth], name: "user." }, () => {
    Route.get("/me", me).name("me");
    Route.patch("/me", updateProfile, { body: updateProfileBody }).name(
      "me.update",
    );
    Route.put("/me/avatar", uploadAvatar(config.uploads)).name("me.avatar");
    Route.post("/journeys", createJourney(config.uploads)).name(
      "journeys.store",
    );
    Route.patch("/journeys/{journeyId}", updateJourney, {
      body: updateJourneyBody,
    }).name("journeys.update");
    Route.delete("/journeys/{journeyId}", deleteJourney).name(
      "journeys.destroy",
    );
    Route.post("/journeys/{journeyId}/steps", createStep(config.uploads, activity)).name(
      "journeys.steps.store",
    );
    Route.patch("/journeys/{journeyId}/steps/{stepId}/position", moveStep, {
      body: moveStepBody,
    }).name("journeys.steps.move");
    Route.post("/journeys/{journeyId}/comments", createComment(activity), {
      body: createCommentBody,
    }).name("journeys.comments.store");
    Route.delete("/journeys/{journeyId}/comments/{commentId}", deleteComment(activity)).name(
      "journeys.comments.destroy",
    );
  });

  Route.group(
    {
      prefix: "/admin",
      middleware: [auth, requireRole("admin")],
      name: "admin.",
    },
    () => {
      Route.get("/users", listUsers).name("users.index");
    },
  );

  Route.version("v2", () => {
    Route.group({ name: "v2." }, () => {
      Route.get("/journeys", listJourneysV2, {
        middleware: [optionalAuth],
      }).name("journeys.index");
      Route.get("/journeys/{journeyId}", showJourneyV2, {
        middleware: [optionalAuth],
      }).name("journeys.show");
    });
  });
}
