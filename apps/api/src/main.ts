import { ConfigError, createKernel, type Kernel } from "@carnet/framework";
import { config } from "./config.js";

// Les routes sont importées AVANT createKernel : le kernel fige le registre
// de routes pendant sa création (étape 3).
import "./routes.js";

/** Crée le kernel ; une config incorrecte arrête le programme avec un message clair. */
function boot(): Kernel {
  try {
    return createKernel(config);
  } catch (error: unknown) {
    if (error instanceof ConfigError) {
      // Le message nomme chaque valeur fautive (CFG-03).
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

/** Le kernel de l'app, exporté une seule fois, depuis ce fichier de démarrage (§ 2.1). */
export const kernel = boot();

// Journal, en-têtes de sécurité, CORS et lecture du corps sont déjà branchés par le kernel.
// À brancher ici quand leurs tickets seront faits :
// kernel.use(rateLimit(config.rateLimit));
// kernel.use(compression());

await kernel.start();
console.log(`[api] à l'écoute sur http://${config.server.host}:${config.server.port}`);
