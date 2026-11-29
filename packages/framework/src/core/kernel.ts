import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createDatabase, createHandle, type DatabaseHandle } from "../db/connection.js";
import { toHandle } from "../db/handle.js";
import { readBody } from "../http/body.js";
import { buildContext, parseTarget } from "../http/context.js";
import { toErrorResponse } from "../http/error-handler.js";
import { send } from "../http/send.js";
import { validateAndRun } from "../http/validate.js";
import { compose } from "../middleware/compose.js";
import { cors } from "../middleware/cors.js";
import { logger } from "../middleware/logger.js";
import { securityHeaders } from "../middleware/security-headers.js";
import { getRoutes } from "../router/registry.js";
import { createResolver, type RouteMatch } from "../router/resolve.js";
import { Route } from "../router/route.js";
import type { Context, HttpResponse, Middleware } from "../types.js";
import type { FrameworkConfig } from "./config.js";
import { buildChain, withErrorHandling } from "./pipeline.js";
import { validateConfig } from "./validate-config.js";

/** Ce que l'app reçoit : de quoi ajouter des middlewares, démarrer et arrêter le serveur. */
export interface Kernel {
    /** La base, à passer aux requêtes construites : insert(...).run(kernel.db). Pas de SQL brut. */
    readonly db: DatabaseHandle;
    /** Ajoute un middleware global : il s'exécute pour toutes les requêtes, après ceux déjà ajoutés. */
    use(middleware: Middleware): void;
    /** Lance le serveur HTTP sur config.server.host et config.server.port. */
    start(): Promise<void>;
    /** Arrête de prendre des requêtes, laisse finir celles en cours, puis ferme la base. */
    stop(): Promise<void>;
}

/**
 * Crée le kernel (§ 2.1). Quatre étapes, dans cet ordre :
 *
 *   1. valider la config : une config fausse arrête tout ici, avant d'ouvrir quoi que ce soit ;
 *   2. créer la connexion à la base ;
 *   3. préparer les routes : figer le registre, puis construire le résolveur ;
 *   4. créer le serveur node:http (il n'écoute qu'à start()).
 *
 * Les routes doivent donc être déclarées AVANT createKernel : après le gel, Route.get() lève.
 */
export function createKernel(config: FrameworkConfig): Kernel {
    // 1. Lève ConfigError en nommant chaque valeur fautive.
    validateConfig(config);

    // 2. Le pool ne se connecte vraiment qu'à la première requête SQL.
    // Une connexion inactive coupée par la base est notée dans les logs, sans arrêter le serveur.
    const db = createDatabase(config.database.url, console.error);
    // Les contrôleurs ne reçoivent qu'une poignée : pas de db.query(sql) possible dans l'app (§ 2.7).
    const handle = toHandle(db);

    // 3. Les routes sans version reçoivent la version par défaut, puis sont compilées une fois.
    Route.freeze(config.api.defaultVersion);
    const resolver = createResolver(getRoutes());

    // Les détails d'une erreur (message, pile) ne sont montrés qu'en développement.
    const env = config.env === "production" ? "production" : "development";
    const onError = (error: unknown): HttpResponse => toErrorResponse(error, env, console.error);

    // Middlewares globaux exigés par le sujet, dans cet ordre (voir la doc MWO) ;
    // ceux ajoutés par kernel.use() viennent après.
    const globals: Middleware[] = [
        logger(),
        securityHeaders(config.securityHeaders, onError),
        cors(config.cors, onError),
    ];

    /** Traite une requête de bout en bout et renvoie toujours une réponse. */
    async function respond(req: IncomingMessage): Promise<HttpResponse> {
        // Une erreur avant le contrôleur (404, 405, 413, JSON invalide…) est gardée ici,
        // puis relancée au bout de la chaîne : les middlewares globaux tournent quand même
        // (journal, en-têtes de sécurité et CORS aussi sur les réponses d'erreur).
        let failure: unknown = undefined;
        let match: RouteMatch | undefined;
        let body: unknown = undefined;
        try {
            // String() : sur un serveur, Node donne toujours la méthode ; son type dit
            // undefined seulement parce qu'il sert aussi aux requêtes envoyées par un client.
            match = resolver.resolve(String(req.method), parseTarget(req.url).path);
            body = await readBody(req, config.server.bodyLimitBytes);
        } catch (error: unknown) {
            failure = error;
        }

        const ctx = buildContext(req, match?.resolved ?? null, match?.params ?? {}, false, body, handle);
        const handler = async (c: Context): Promise<HttpResponse> => {
            if (match === undefined || failure !== undefined) throw failure;
            // Le schéma de la route (VAL-07) passe avant le contrôleur : 422 sinon, corps nettoyé sinon.
            return validateAndRun(match.route.schemas, match.route.controller)(c);
        };

        const run = withErrorHandling(compose(buildChain(globals, match?.route), handler), onError);
        return run(ctx);
    }

    /**
     * Le trajet complet d'une requête (KRN-02) : respond() fabrique la réponse,
     * send() l'écrit. Si l'écriture elle-même échoue (ex. un contrôleur a mis un
     * retour à la ligne dans un en-tête), rien n'est encore parti : on envoie une 500 à la place.
     */
    async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
        try {
            await send(res, await respond(req));
        } catch (error: unknown) {
            await send(res, onError(error));
        }
    }

    // 4. Le serveur : chaque requête passe par handleRequest().
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
        void handleRequest(req, res);
    });

    /** Arrête de prendre des requêtes, laisse finir celles en cours, puis ferme la base. */
    async function stop(): Promise<void> {
        // Un second Ctrl+C pendant l'arrêt n'est plus intercepté : il coupe tout de suite.
        process.off("SIGTERM", onSignal);
        process.off("SIGINT", onSignal);
        if (server.listening) {
            // close() refuse les nouvelles connexions et attend la fin des requêtes en cours.
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
                // Les connexions keep-alive inactives garderaient le serveur ouvert : on les ferme.
                server.closeIdleConnections();
            });
        }
        await db.close();
    }

    /**
     * SIGTERM (docker stop) ou SIGINT (Ctrl+C) : arrêt propre au lieu d'une coupure nette.
     * Une fois le serveur et la base fermés, plus rien ne tourne : le processus se termine seul.
     * Si la fermeture échoue, l'erreur remonte et Node s'arrête avec un code d'erreur.
     */
    function onSignal(): void {
        void stop();
    }

    return {
        db: createHandle(db),

        use(middleware) {
            globals.push(middleware);
        },

        start() {
            return new Promise((resolve, reject) => {
                // Port déjà pris, adresse invalide… : start() échoue au lieu de planter le processus.
                server.once("error", reject);
                server.listen(config.server.port, config.server.host, () => {
                    server.off("error", reject);
                    // Les signaux ne sont écoutés que pendant que le serveur tourne.
                    process.once("SIGTERM", onSignal);
                    process.once("SIGINT", onSignal);
                    resolve();
                });
            });
        },

        stop,
    };
}
