import { authenticate, requireRole, Route, type FrameworkConfig } from "@carnet/framework";
import { moveStepBody, updateJourneyBody } from "./schemas.js";
import { createJourney, deleteJourney, updateJourney } from "./controllers/journeys.js";
import { createStep, moveStep } from "./controllers/steps.js";
import { status } from "./controllers/status.js";
import type { Metrics } from "./metrics.js";
import { login, register } from "./controllers/auth.js";
import { me, showAvatar } from "./controllers/users.js";
import { loginBody, registerBody } from "./schemas.js";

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
export function registerRoutes(config: FrameworkConfig, metrics: Metrics): void {
    /** Vérifie le jeton et remplit ctx.user ; 401 sans jeton valide. */
    const auth = authenticate(config.auth.jwtSecret);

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
    Route.post("/auth/register", register, { body: registerBody }).name("auth.register");
    Route.post("/auth/login", login, { body: loginBody }).name("auth.login");
    // L'image de profil : son URL est donnée par GET /me.
    Route.get("/users/{userId}/avatar", showAvatar).name("users.avatar");
    // À venir : liste et détail des carnets publics.
});

    /** Authentifié : un jeton valide est obligatoire. */
    Route.group({ middleware: [auth], name: "user." }, () => {
        // APP-22 : en multipart (couverture), donc pas de schéma sur la route :
        // le contrôleur valide lui-même les champs du formulaire.
        Route.post("/journeys", createJourney(config.uploads)).name("journeys.store");
        // APP-24 : seulement la propriétaire ; pour les autres, 404 comme si le carnet n'existait pas.
        Route.patch("/journeys/{journeyId}", updateJourney, { body: updateJourneyBody }).name("journeys.update");
        Route.delete("/journeys/{journeyId}", deleteJourney).name("journeys.destroy");
        // APP-25 : seulement sur un carnet dont on est la propriétaire (404 sinon).
        Route.post("/journeys/{journeyId}/steps", createStep(config.uploads)).name("journeys.steps.store");
        // APP-26 : corps JSON, validé par le kernel avant le contrôleur (422 sinon).
        Route.patch("/journeys/{journeyId}/steps/{stepId}/position", moveStep, { body: moveStepBody }).name(
            "journeys.steps.move",
        );
        Route.get("/me", me).name("me");
        // À venir : profil courant, commentaires.
    });

    /** Admin : un jeton valide ET le rôle admin (401 sans jeton, 403 avec un autre rôle). */
    Route.group({ prefix: "/admin", middleware: [auth, requireRole("admin")], name: "admin." }, () => {
        // À venir : routes réservées aux administrateurs.
    });

    // ─── v2 : la forme détaillée des carnets (§ 3.3) ──────────────────────────

    Route.version("v2", () => {
        // À venir : liste détaillée des carnets (auteur, couverture, tags, dates de modification).
    });
}
