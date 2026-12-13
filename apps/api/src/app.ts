import { compression, createKernel, createRateLimit, type FrameworkConfig, type Kernel, type Middleware } from "@carnet/framework";
import { createActivity } from "./activity.js";
import { createMetrics } from "./metrics.js";
import { registerRoutes } from "./routes.js";

const METRICS_ROUTE = "public.metrics";

interface App {
    readonly kernel: Kernel;
    stop(): Promise<void>;
}

/**
 * Assemble l'app : routes, kernel, puis métriques, limitation de débit (sauf GET /metrics) et compression.
 * Utilisée par : boot (main.ts), et les tests (apps/test/support/app.ts, apps/test/metrics.test.ts).
 */
export function createApp(config: FrameworkConfig): App {
    const metrics = createMetrics();
    const activity = createActivity();
    registerRoutes(config, metrics, activity);
    const kernel = createKernel(config);

    const rateLimit = createRateLimit(config.rateLimit);
    kernel.use(metrics.record);
    const limited: Middleware = (ctx, next) =>
        ctx.route?.name === METRICS_ROUTE ? next() : rateLimit.middleware(ctx, next);
    kernel.use(limited);
    kernel.use(compression(config.compression.thresholdBytes));
    kernel.use(metrics.measure);

    return {
        kernel,
        async stop() {
            rateLimit.stop();
            await kernel.stop();
        },
    };
}
