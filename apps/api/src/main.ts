import { ConfigError, createKernel, type Kernel } from "@carnet/framework";
import { config } from "./config.js";

// Les routes de l'app seront importées ici, AVANT createKernel :
// le kernel fige le registre de routes pendant sa création (étape 3).
// import "./routes.js";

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

await kernel.start();
console.log(`[api] à l'écoute sur http://${config.server.host}:${config.server.port}`);
