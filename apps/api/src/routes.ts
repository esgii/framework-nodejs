import { config } from "./config.js";
import {
  authenticate,
  json,
  requireRole,
  Route,
  serveUploads,
} from "@carnet/framework";
import {
  listJourneysV1,
  listJourneysV2,
  showJourneyV1,
  showJourneyV2,
} from "./journeys/controllers.js";

/**
 * Toutes les routes de l'app, rangées par niveau d'accès puis par version.
 * Ce fichier est importé par main.ts AVANT createKernel : le kernel fige le registre.
 *
 * Les middlewares globaux (journal, en-têtes de sécurité, CORS, lecture du corps)
 * sont branchés par le kernel : rien à répéter ici.
 */

/** Vérifie le jeton et remplit ctx.user ; 401 sans jeton valide. */
const auth = authenticate(config.auth.jwtSecret);
/** Sans jeton : ctx.user = null et la requête continue. Jeton faux : 401 quand même. */
const optionalAuth = authenticate(config.auth.jwtSecret, { optional: true });

// ─── v1 : la version par défaut (config.api.defaultVersion) ───────────────

/** Public : accessible sans jeton. */
Route.group({ name: "public." }, () => {
  // Route d'état : utilisée par le HEALTHCHECK Docker et pour la démonstration (§ 3.4).
  Route.get("/status", () => json({ status: "ok" })).name("status");
  // Liste des carnets (APP-20) : publics pour tout le monde, + mes carnets privés si je suis connecté.
  Route.get("/journeys", listJourneysV1, { middleware: [optionalAuth] }).name(
    "journeys.index",
  );
  // Les fichiers téléversés (couvertures, photos, avatars), servis en flux.
  // Nommée pour que les réponses génèrent leurs URL avec url("public.files.show", { path }).
  Route.get("/uploads/{path*}", serveUploads(config.uploads)).name(
    "files.show",
  );
  // Détail d'un carnet  : 404 s'il n'existe pas ou s'il est privé et pas à moi.
  Route.get("/journeys/{journeyId}", showJourneyV1, {
    middleware: [optionalAuth],
  }).name("journeys.show");
});

/** Authentifié : un jeton valide est obligatoire. */
Route.group({ middleware: [auth], name: "user." }, () => {
  // À venir : profil courant, création et modification de ses carnets, étapes, commentaires.
});

/** Admin : un jeton valide ET le rôle admin (401 sans jeton, 403 avec un autre rôle). */
Route.group(
  {
    prefix: "/admin",
    middleware: [auth, requireRole("admin")],
    name: "admin.",
  },
  () => {
    // À venir : routes réservées aux administrateurs.
  },
);

// ─── v2 : la forme détaillée des carnets (§ 3.3) ──────────────────────────

Route.version("v2", () => {
  // Préfixe de nom "v2." : les noms sont uniques dans tout le registre,
  // et "public.journeys.index" est déjà pris par la v1.
  Route.group({ name: "v2." }, () => {
    // Liste détaillée des carnets (APP-21) : auteur, couverture, tags, date de modification.
    Route.get("/journeys", listJourneysV2, { middleware: [optionalAuth] }).name(
      "journeys.index",
    );
    // Détail d'un carnet avec ses étapes ET ses commentaires, en une seule requête SQL (APP-23).
    Route.get("/journeys/{journeyId}", showJourneyV2, {
      middleware: [optionalAuth],
    }).name("journeys.show");
  });
});
