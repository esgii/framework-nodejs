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
import {
  listJourneysV1,
  listJourneysV2,
  showJourneyV1,
  showJourneyV2,
} from "./journeys/controllers.js";
import { createComment, deleteComment, listJourneyComments, streamJourneyActivity } from "./comments/controllers.js";
import type { Activity } from "./activity.js";
import type { Metrics } from "./metrics.js";
import { listUsers } from "./controllers/admin.js";

/**
 * Toutes les routes de l'app, rangées par niveau d'accès puis par version.
 * Appelée par main.ts AVANT createKernel : le kernel fige le registre.
 *
 * Une fonction plutôt qu'un fichier qui déclare tout en étant importé : les tests de l'app
 * déclarent les routes à chaque test (le registre est vidé entre deux tests, QA-01),
 * avec leur propre config (base de test, dossier d'uploads temporaire).
 *
 * Les middlewares globaux (journal, en-têtes de sécurité, CORS, lecture du corps)
 * sont branchés par le kernel : rien à répéter ici.
 */
export function registerRoutes(
  config: FrameworkConfig,
  metrics: Metrics,
  activity: Activity,
): void {
  /** Vérifie le jeton et remplit ctx.user ; 401 sans jeton valide. */
  const auth = authenticate(config.auth.jwtSecret);
  /** Les rooms WebSocket (une par carnet), partagées par toutes les connexions de cette app. */
  const rooms = createRooms();
  /** Sans jeton : ctx.user = null et la requête continue. Jeton faux : 401 quand même. */
  const optionalAuth = authenticate(config.auth.jwtSecret, { optional: true });

  // ─── v1 : la version par défaut (config.api.defaultVersion) ───────────────

  /** Public : accessible sans jeton. */
  Route.group({ name: "public." }, () => {
    // Route d'état (APP-43) : utilisée par le HEALTHCHECK Docker et pour la démonstration (§ 3.4).
    Route.get("/status", status).name("status");
    // Route de métriques (APP-44) : requêtes par statut, 429, temps de réponse, effet de la compression.
    // Publique comme /status : elle ne contient que des compteurs, aucune donnée de compte.
    Route.get("/metrics", metrics.show).name("metrics");

    // Comptes (§ 3.1)
    // Le schéma déclaré sur la route est appliqué par le kernel (VAL-07) : 422 si le corps est invalide,
    // sinon le contrôleur reçoit le corps nettoyé et typé.
    Route.post("/auth/register", register, { body: registerBody }).name(
      "auth.register",
    );
    Route.post("/auth/login", login, { body: loginBody }).name("auth.login");
    // L'image de profil : son URL est donnée par GET /me.
    Route.get("/users/{userId}/avatar", showAvatar(config.uploads)).name(
      "users.avatar",
    );
    // APP-30 : toutes les images envoyées (couvertures, photos d'étapes, avatars), en flux.
    // {path*} : fin de chemin ; serveUploads refuse de sortir du dossier (404 sur un ../).
    // Les URL sont générées par fileUrl() avec le nom « public.files.show », jamais écrites à la main.
    Route.get("/files/{path*}", serveUploads(config.uploads)).name(
      "files.show",
    );

    // BON-02 : discussion en direct et lecteurs connectés, en WebSocket (ws://…/v1/journeys/5/live?token=…).
    // Le jeton est lu dans ?token= : un navigateur ne peut pas mettre d'en-tête Authorization
    // sur new WebSocket(url). canJoinJourney refuse un carnet non lisible (404) avant la connexion.
    Route.get("/journeys/{journeyId}/live", liveJourney(rooms), {
      middleware: [
        authenticate(config.auth.jwtSecret, { queryParam: "token" }),
        canJoinJourney,
      ],
    }).name("journeys.live");
    // Liste des carnets (APP-20) : publics pour tout le monde, + mes carnets privés si je suis connecté.
    Route.get("/journeys", listJourneysV1, { middleware: [optionalAuth] }).name(
      "journeys.index",
    );
    // Détail d'un carnet (APP-23) : 404 s'il n'existe pas ou s'il est privé et pas à moi.
    Route.get("/journeys/{journeyId}", showJourneyV1, {
      middleware: [optionalAuth],
    }).name("journeys.show");
    // APP-28 : les commentaires d'un carnet lisible, paginés, du plus ancien au plus récent.
    // Même chemin que POST (groupe authentifié) : le routeur range les deux méthodes sous le même motif.
    Route.get("/journeys/{journeyId}/comments", listJourneyComments, {
      middleware: [optionalAuth],
    }).name("journeys.comments.index");
    // BON-01 : le fil d'activité d'un carnet lisible, en Server-Sent Events.
    Route.get("/journeys/{journeyId}/events", streamJourneyActivity(activity), {
      middleware: [optionalAuth],
    }).name("journeys.events");
    // Les fichiers téléversés (couvertures, photos), servis en flux.
  });

  /** Authentifié : un jeton valide est obligatoire. */
  Route.group({ middleware: [auth], name: "user." }, () => {
    // APP-12 : le profil de la personne connectée.
    Route.get("/me", me).name("me");
    // APP-13 : changer le nom affiché (JSON validé par le kernel, 422 sinon).
    Route.patch("/me", updateProfile, { body: updateProfileBody }).name(
      "me.update",
    );
    // APP-13 : envoyer l'avatar, en multipart : pas de schéma sur la route, le contrôleur lit le formulaire.
    Route.put("/me/avatar", uploadAvatar(config.uploads)).name("me.avatar");
    // APP-22 : en multipart (couverture), donc pas de schéma sur la route :
    // le contrôleur valide lui-même les champs du formulaire.
    Route.post("/journeys", createJourney(config.uploads)).name(
      "journeys.store",
    );
    // APP-24 : seulement la propriétaire ; pour les autres, 404 comme si le carnet n'existait pas.
    Route.patch("/journeys/{journeyId}", updateJourney, {
      body: updateJourneyBody,
    }).name("journeys.update");
    Route.delete("/journeys/{journeyId}", deleteJourney).name(
      "journeys.destroy",
    );
    // APP-25 : seulement sur un carnet dont on est la propriétaire (404 sinon).
    Route.post("/journeys/{journeyId}/steps", createStep(config.uploads, activity)).name(
      "journeys.steps.store",
    );
    // APP-26 : corps JSON, validé par le kernel avant le contrôleur (422 sinon).
    Route.patch("/journeys/{journeyId}/steps/{stepId}/position", moveStep, {
      body: moveStepBody,
    }).name("journeys.steps.move");
    // APP-27 : commenter un carnet lisible (public, ou le sien) ; l'auteur vient du jeton.
    Route.post("/journeys/{journeyId}/comments", createComment(activity), {
      body: createCommentBody,
    }).name("journeys.comments.store");
    // APP-29 : suppression logique, par l'auteur du commentaire ou la propriétaire du carnet (404 sinon).
    Route.delete("/journeys/{journeyId}/comments/{commentId}", deleteComment(activity)).name(
      "journeys.comments.destroy",
    );
    // À venir : modification du profil.
  });

  /** Admin : un jeton valide ET le rôle admin (401 sans jeton, 403 avec un autre rôle). */
  Route.group(
    {
      prefix: "/admin",
      middleware: [auth, requireRole("admin")],
      name: "admin.",
    },
    () => {
      // APP-15 : GET /v1/admin/users, nom « admin.users.index ».
      // 401 sans jeton, 403 avec le rôle user : c'est le groupe qui protège, pas le contrôleur.
      Route.get("/users", listUsers).name("users.index");
    },
  );

  // ─── v2 : la forme détaillée des carnets (§ 3.3) ──────────────────────────

  Route.version("v2", () => {
    // Préfixe de nom "v2." : les noms sont uniques dans tout le registre,
    // et "public.journeys.index" est déjà pris par la v1.
    Route.group({ name: "v2." }, () => {
      // Liste détaillée des carnets (APP-21) : auteur, couverture, tags, date de modification.
      Route.get("/journeys", listJourneysV2, {
        middleware: [optionalAuth],
      }).name("journeys.index");
      // Détail d'un carnet avec ses étapes ET ses commentaires, en une seule requête SQL (APP-23).
      Route.get("/journeys/{journeyId}", showJourneyV2, {
        middleware: [optionalAuth],
      }).name("journeys.show");
    });
  });
}
