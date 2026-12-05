import { compression, createKernel, createRateLimit, type FrameworkConfig, type Kernel, type Middleware } from "@carnet/framework";
import { createActivity } from "./activity.js";
import { createMetrics } from "./metrics.js";
import { registerRoutes } from "./routes.js";

/** Le nom complet de la route de métriques (groupe « public. »), exemptée de la limitation de débit. */
const METRICS_ROUTE = "public.metrics";

/** L'app assemblée : le kernel, et de quoi tout arrêter proprement. */
export interface App {
    readonly kernel: Kernel;
    /** Arrête le serveur, ferme la base et vide les compteurs de la limitation de débit. */
    stop(): Promise<void>;
}

/**
 * Assemble l'app : routes, kernel, puis middlewares ajoutés à ceux du kernel.
 * Utilisée par main.ts ET par les tests de l'app : les deux tournent avec exactement le même branchement.
 *
 * Ordre des middlewares ajoutés (après journal, en-têtes de sécurité et CORS, branchés par le kernel) :
 * 1. metrics.record : mesure tout, y compris les 429 et la taille après compression (APP-44) ;
 * 2. la limitation de débit : 429 au-delà de rateLimit.max requêtes par fenêtre, par IP (MW-05),
 *    sauf sur GET /metrics : pendant la démonstration, on doit pouvoir lire le nombre de 429
 *    juste après les avoir provoqués, sans attendre la fin de la fenêtre ;
 * 3. la compression gzip des réponses de plus de 1 Ko (MW-06) ;
 * 4. metrics.measure : la taille des réponses avant compression (APP-44).
 */
export function createApp(config: FrameworkConfig): App {
    const metrics = createMetrics();
    // Le fil d'activité des carnets (BON-01) : partagé par les routes qui écrivent et celle qui diffuse.
    const activity = createActivity();
    // Les routes sont déclarées AVANT createKernel : le kernel fige le registre de routes.
    registerRoutes(config, metrics, activity);
    const kernel = createKernel(config);

    const rateLimit = createRateLimit(config.rateLimit);
    kernel.use(metrics.record);
    const limited: Middleware = (ctx, next) =>
        ctx.route?.name === METRICS_ROUTE ? next() : rateLimit.middleware(ctx, next);
    kernel.use(limited);
    kernel.use(compression());
    kernel.use(metrics.measure);

    return {
        kernel,
        async stop() {
            rateLimit.stop();
            await kernel.stop();
        },
    };
}
