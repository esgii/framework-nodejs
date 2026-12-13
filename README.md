# Carnet

API de carnets de voyage, construite sur un framework HTTP maison (`packages/framework`).

## Installation et lancement en local

Prérequis : Node.js 22.18 ou plus récent (les scripts `.ts` sont lancés directement par Node) et Docker pour PostgreSQL 16.

```bash
git clone <url-du-dépôt> carnet && cd carnet
npm ci

# PostgreSQL en local : la base "carnet" reçoit les tables au premier démarrage
docker run -d --name carnet-db -p 5432:5432 \
  -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=carnet \
  -v "$PWD/apps/api/migrations:/docker-entrypoint-initdb.d:ro" \
  postgres:16

cp .env.example .env
# puis remplir JWT_SECRET, par exemple avec : openssl rand -base64 48

npm run dev
curl -i localhost:3000/v1/status    # 200 si l'API et la base répondent
```

Pour les tests, `npm test` utilise une base à part, `TEST_DATABASE_URL` (par défaut `postgres://postgres:test@localhost:5432/test`). Les tests créent eux-mêmes les tables dont ils ont besoin (ceux de l'app dans un schéma à part, avec les migrations), la base peut donc être vide. Avec le conteneur ci-dessus :

```bash
docker exec carnet-db createdb -U postgres test
TEST_DATABASE_URL=postgres://postgres:dev@localhost:5432/test npm test
```

## Variables d'environnement

Elles sont toutes lues dans `apps/api/src/config.ts`, le seul fichier qui lit `process.env`. `.env.example` les liste avec leur valeur par défaut. Au démarrage, le kernel vérifie la configuration (CFG-03) : une valeur absente ou incorrecte arrête le programme avec un message qui la nomme.

| Variable               | Défaut                                  | Rôle                                                                              |
| ---------------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| `DATABASE_URL`         | aucun, **obligatoire**                  | Connexion PostgreSQL (`postgres://...`)                                           |
| `JWT_SECRET`           | aucun, **obligatoire**                  | Clé de signature des jetons, au moins 32 caractères                               |
| `NODE_ENV`             | `development`                           | `development`, `production` ou `test`                                             |
| `HOST`                 | `0.0.0.0`                               | Adresse d'écoute                                                                  |
| `PORT`                 | `3000`                                  | Port d'écoute                                                                     |
| `BODY_LIMIT_BYTES`     | `1000000`                               | Taille maximale d'un corps de requête (413 au-delà)                               |
| `TRUST_PROXY`          | `false`                                 | `true` : l'IP du client est lue dans `X-Forwarded-For` (seulement derrière proxy) |
| `JWT_TTL_SECONDS`      | `3600`                                  | Durée de validité d'un jeton                                                      |
| `BCRYPT_COST`          | `12`                                    | Coût du hachage des mots de passe (4 à 31)                                        |
| `CORS_ENABLED`         | `false`                                 | Active les en-têtes CORS                                                          |
| `CORS_ORIGINS`         | vide                                    | Origines autorisées, séparées par des virgules                                    |
| `UPLOAD_DIR`           | `uploads`                               | Dossier des fichiers envoyés                                                      |
| `UPLOAD_MAX_BYTES`     | `5000000`                               | Taille maximale d'un fichier envoyé                                               |
| `UPLOAD_ALLOWED_TYPES` | `image/jpeg,image/png,image/webp`       | Types MIME acceptés                                                               |
| `RATE_LIMIT_MAX`       | `100`                                   | Requêtes autorisées par IP et par fenêtre (429 au-delà)                           |
| `RATE_LIMIT_WINDOW_MS` | `60000`                                 | Durée de la fenêtre de limitation                                                 |
| `COMPRESSION_THRESHOLD_BYTES` | `1024`                           | Taille minimale d'une réponse pour être compressée en gzip                        |
| `API_DEFAULT_VERSION`  | `v1`                                    | Version donnée aux routes déclarées hors de `Route.version(...)`                  |
| `DB_PASSWORD`          | aucun                                   | Docker Compose uniquement : mot de passe du service `db`                          |
| `TEST_DATABASE_URL`    | `postgres://postgres:test@localhost:5432/test` | Tests uniquement : base utilisée par `npm test`                            |

## Architecture

Le dépôt est un monorepo npm (workspaces) :

```
packages/framework/   le framework HTTP, sans rien de propre à l'app
  src/core/           kernel (serveur, arrêt propre), chaîne d'une requête, validation de la config
  src/router/         déclaration des routes, groupes, versions, résolution (404, 405)
  src/middleware/     compose (modèle en oignon), logger, CORS, en-têtes de sécurité, auth, rôles, débit, compression
  src/http/           contexte, lecture du corps, validation, réponses, erreurs, sérialiseurs, SSE, multipart
  src/validation/     schémas de validation (v.string(), v.object()...)
  src/db/             connexion PostgreSQL et petit constructeur de requêtes
  src/security/       hachage des mots de passe (bcrypt) et jetons JWT
  src/files/          stockage et envoi des fichiers téléversés
  src/websocket/      poignée de main et trames WebSocket, salles
  src/realtime/       diffusion d'événements (SSE)
  src/cli/            interface en ligne de commande (bonus)
  src/index.ts        la seule porte d'entrée publique du framework
  test/               tests du framework, couverture à 100 %
apps/api/             l'application Carnet, qui n'importe que @carnet/framework
  src/main.ts         démarrage : crée le kernel et l'écoute
  src/app.ts          middlewares globaux de l'app (métriques, débit, compression)
  src/routes.ts       toutes les routes, groupées par niveau d'accès (public, utilisateur, admin)
  src/config.ts       lecture des variables d'environnement
  migrations/         schéma SQL, joué par PostgreSQL au premier démarrage
apps/test/            tests de l'app contre une vraie base
```

**Trajet d'une requête.** Le kernel résout la route (méthode et chemin), lit le corps, puis construit le contexte. La chaîne de middlewares s'exécute en oignon, dans cet ordre : les globaux (dans l'ordre des `kernel.use(...)`), ceux des groupes du plus externe au plus interne, puis ceux de la route. Au centre, le schéma de la route valide le corps (422 sinon) avant d'appeler le contrôleur. Le contrôleur renvoie un objet réponse (`json()`, `created()`...) sans toucher à l'objet `res` de Node : c'est le kernel qui l'écrit. Toute erreur levée en chemin, y compris un 404 ou un 405, remonte jusqu'au gestionnaire d'erreurs, qui produit le format d'erreur unique. Les middlewares globaux s'exécutent aussi autour des réponses d'erreur : journal, en-têtes de sécurité et CORS s'appliquent partout.

## Déconnexion

Il n'y a pas de route de déconnexion, et c'est voulu (APP-14). Les jetons JWT sont sans état : le serveur ne garde aucune liste de sessions, il vérifie seulement la signature et la date d'expiration de chaque jeton.

Pour se déconnecter, le client supprime le jeton qu'il a stocké (mémoire, `localStorage`...) et n'envoie plus d'en-tête `Authorization`. Le jeton reste valable jusqu'à son expiration (`JWT_TTL_SECONDS`, une heure par défaut), comme le prévoit le sujet : c'est l'expiration qui fait foi. Une copie du jeton volée avant la déconnexion fonctionnerait donc jusqu'à cette échéance, d'où une durée de validité courte.

## Commandes

| Commande             | Rôle                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `npm run dev`        | Lance l'API en développement (tsx watch, lit `.env`)                   |
| `npm run cli`        | Lance l'API avec l'interface en ligne de commande (bonus BON-04)       |
| `npm run typecheck`  | Vérifie les types de tout le monorepo                                  |
| `npm test`           | Lance les tests avec le seuil de couverture à 100 %                    |
| `npm run build`      | Construit le bundle de production dans `dist/`                         |
| `npm start`          | Lance le bundle (`dist/main.js`), lit `.env` s'il existe               |
| `npm run check-deps` | Échoue si un `package.json` contient une dépendance hors liste blanche |

## Interface en ligne de commande (bonus)

`npm run cli` démarre l'API comme `npm run dev`, puis lit des commandes au clavier (`node:readline`, § 4.4). Chaque commande affiche « en cours… » puis son résultat.

| Commande         | Effet                                                                      |
| ---------------- | -------------------------------------------------------------------------- |
| `start`          | Démarre le serveur (sans effet s'il tourne déjà)                           |
| `stop`           | Arrête d'écouter ; la base reste ouverte, `start` relance                  |
| `pause`          | Chaque requête reçoit `503 SERVICE_UNAVAILABLE` au format d'erreur unique  |
| `resume`         | Sort de la pause                                                           |
| `port <n>`       | Change le port ; le serveur est relancé dessus s'il tournait               |
| `host <adresse>` | Change l'adresse d'écoute, même principe                                   |
| `status`         | Affiche l'état : à l'écoute ou arrêté, en pause ou non, adresse            |
| `help`           | Liste les commandes                                                        |
| `exit`           | Arrêt complet (serveur et base), comme Ctrl+C ou Ctrl+D                    |

Démo rapide, dans un second terminal : `curl -i localhost:3000/v1/status` après `pause` (503), puis après `resume` (200), puis après `port 4000` (`localhost:4000`).

La CLI n'est active qu'avec l'option `--cli` : l'image Docker n'en a pas besoin.

## Image Docker

Le `Dockerfile` a deux étapes :

- **build** : installe toutes les dépendances et lance `npm run build`. Les types ne sont pas vérifiés ici : la CI le fait sur chaque pull request, et `tsc` demande plus de mémoire que le serveur de production n'en a (1 Go) ;
- **runtime** : repart d'une image `node:22-alpine` vide, installe seulement les dépendances de production (`npm ci --omit=dev`) et copie `dist/`. Aucun fichier `.ts` ni outil de développement n'est présent dans l'image finale.

Le processus tourne avec l'utilisateur `node` (pas `root`). Les fichiers envoyés vont dans `/data/uploads` (`UPLOAD_DIR`), qui sera un volume. La configuration passe par les variables d'environnement, il n'y a pas de `.env` dans l'image.

```bash
docker build -t carnet-api .
docker run --rm --env-file .env -p 3000:3000 carnet-api
```

Le `HEALTHCHECK` interroge `GET /v1/status` toutes les 10 secondes. Cette route ne répond 200 que si l'API **et** la base répondent (sinon 503). Après 10 secondes de démarrage, 3 échecs de suite rendent le conteneur `unhealthy` : le déploiement échoue (voir « Contrôle de santé au déploiement »). Les migrations SQL ne sont pas dans l'image : c'est le conteneur `db` qui les lit (voir « Création des tables »).

## Docker Compose

`docker-compose.yml` lance deux services :

- **db** : PostgreSQL 16, sans port publié (joignable seulement par l'API, sur le réseau interne de Compose). Ses données sont dans le volume nommé `pgdata` ;
- **api** : l'image du `Dockerfile`, lancée quand `db` est prête (healthcheck `pg_isready`). Elle lit `.env`, mais Compose impose `NODE_ENV=production`, `UPLOAD_DIR=/data/uploads` (volume `uploads`) et une `DATABASE_URL` qui pointe vers `db`. Le port 3000 n'est publié que sur `127.0.0.1` : depuis Internet, l'accès passera par le reverse proxy. Pour la même raison, Compose impose `TRUST_PROXY=true` : l'API ne reçoit que des requêtes du proxy, donc l'IP du client (limite de débit, logs) est lue dans `X-Forwarded-For`, en gardant la **dernière** adresse, celle qu'ajoute le proxy. Les précédentes peuvent être inventées par le client. Sans proxy devant l'API, laisser `TRUST_PROXY` absent.

Les deux services redémarrent seuls (`restart: unless-stopped`), y compris après un redémarrage de la machine.

`.env` doit contenir `DB_PASSWORD` (Compose refuse de démarrer sinon). Générer une valeur sans caractère spécial, car elle est insérée dans une URL :

```bash
openssl rand -hex 32
```

```bash
docker compose up -d --build --wait   # construit, démarre db puis api, attend qu'ils soient healthy
docker compose ps              # état et healthchecks
docker compose logs -f api
docker compose down            # arrête, les volumes (données) sont conservés
```

`docker compose down -v` supprime aussi les volumes, donc **toute la base et les fichiers envoyés**.

## Reverse proxy HTTPS

Le serveur de production fait déjà tourner Apache sur les ports 80 et 443 pour d'autres sites. L'API n'a donc pas son propre proxy (Caddy) dans `docker-compose.yml` : c'est Apache qui reçoit les requêtes HTTPS du sous-domaine de l'API et les transmet à `127.0.0.1:3000`, le seul port publié par le conteneur `api`.

`deploy/apache/carnet.conf` est le modèle du site Apache (remplacer `carnet.example.com` par le vrai nom de domaine). Il a besoin des modules `proxy`, `proxy_http` et `headers`. Le certificat Let's Encrypt est obtenu et renouvelé par certbot, qui ajoute lui-même le site HTTPS et la redirection depuis HTTP :

```bash
sudo a2enmod proxy proxy_http headers
sudo a2ensite carnet
sudo apache2ctl configtest && sudo systemctl reload apache2
sudo certbot --apache -d <domaine>
```

**Temps réel derrière Apache.** Le flux Server-Sent Events (`/v1/journeys/{id}/events`) passe sans réglage : l'API envoie un ping toutes les 15 secondes, sous le `ProxyTimeout 60`, et Apache ne compresse pas `text/event-stream`. Le WebSocket (`/v1/journeys/{id}/live`) a besoin de l'option `upgrade=websocket` du `ProxyPass` (Apache 2.4.47 ou plus récent). certbot recopie le site HTTP dans `carnet-le-ssl.conf` quand il crée le certificat : si ce fichier existe déjà, c'est lui qu'il faut modifier, puisque c'est lui qui sert le HTTPS.

**Surveillance.** `.github/workflows/uptime.yml` interroge `GET /v1/status` toutes les 6 heures et échoue si l'API ne répond pas, ce qui déclenche un email de GitHub. Il lit l'adresse de l'API dans la variable de dépôt `API_URL` (Settings → Secrets and variables → Actions → Variables).

## Déploiement sur le serveur

Prérequis : un VPS Linux avec Docker (service activé au démarrage), Apache et certbot, et un enregistrement DNS `A` du sous-domaine de l'API vers l'IP du serveur. Seuls les ports 22, 80 et 443 doivent être ouverts.

Première installation :

```bash
git clone -b main <url-du-dépôt> /var/www/carnet
cd /var/www/carnet
cat > .env <<EOF
NODE_ENV=production
JWT_SECRET=$(openssl rand -base64 48 | tr -d '\n')
DB_PASSWORD=$(openssl rand -hex 32)
CORS_ENABLED=false
EOF
chmod 600 .env
sudo systemctl enable docker
sudo docker compose up -d --build --wait
```

Les secrets sont générés sur le serveur et n'en sortent pas. Le dossier ne doit être publié par aucun `DocumentRoot` Apache. Configurer ensuite le reverse proxy (section précédente).

Mise à jour :

```bash
cd /var/www/carnet
git pull
sudo docker compose up -d --build --wait
```

Après un redémarrage de la machine, Apache, Docker et les conteneurs (`restart: unless-stopped`) repartent seuls.

### Contrôle de santé au déploiement

`--wait` fait attendre `docker compose up` jusqu'à ce que chaque service soit **healthy** : `db` avec `pg_isready`, `api` avec le `HEALTHCHECK` du Dockerfile sur `GET /v1/status`.

- L'API et la base répondent : la commande se termine avec le code `0`, le déploiement est réussi.
- L'API ne répond pas (plantage au démarrage, mauvaise config, base injoignable) : le conteneur devient `unhealthy`, la commande **échoue** avec un code d'erreur. Un script ou une CI qui l'enchaîne s'arrête là.

```bash
sudo docker compose up -d --build --wait
echo $?                          # 0 : sain ; autre chose : déploiement en échec
sudo docker compose ps           # colonne STATUS : healthy / unhealthy
sudo docker compose logs api     # pourquoi l'API ne répond pas
```

Démonstration d'un échec, sans toucher au code : faire écouter l'API sur un autre port que celui que le healthcheck interroge.

```bash
echo "PORT=4000" >> .env
docker compose up -d --build --wait    # échoue au bout d'environ 40 s : api unhealthy
echo $?                                # différent de 0
sed -i '' '/^PORT=4000$/d' .env        # remettre comme avant (sur Linux : sed -i)
docker compose up -d --build --wait    # repasse : healthy
```

### Arrêt propre

`docker compose stop api` (et un redéploiement) envoie **SIGTERM** au conteneur. Le `CMD` du Dockerfile est sous forme de tableau (`["node", …]`) : Node est le processus principal du conteneur et reçoit le signal lui-même, sans shell intermédiaire. Le kernel arrête alors d'accepter des connexions, laisse finir les requêtes en cours, ferme la base, et le processus se termine avec le code 0. Compose laisse 20 secondes (`stop_grace_period`) avant de couper de force.

```bash
docker compose stop api
docker compose logs --tail 3 api
# [kernel] SIGTERM reçu : arrêt propre (requêtes en cours terminées, puis base fermée)
# [kernel] arrêt terminé : serveur et base fermés
docker compose ps -a api           # STATUS : Exited (0) ; Exited (137) voudrait dire « tué de force »
```

Le test « laisse finir la requête en cours avant de fermer » (`packages/framework/test/core/kernel.test.ts`) vérifie qu'une requête lancée avant SIGTERM reçoit bien sa réponse.

### Création des tables

Le docker-compose monte le dossier `apps/api/migrations/` dans `/docker-entrypoint-initdb.d/` du service `db`. Postgres exécute ses fichiers `.sql` dans l'ordre alphabétique (`001_init.sql`, puis `002_...`), **une seule fois**, au premier démarrage, quand le volume `pgdata` est vide. Sur une première installation, les tables sont donc créées sans rien faire.

Le test `apps/test/schema.test.ts` applique `001_init.sql` sur une base vide et vérifie les contraintes (email unique, clés étrangères, suppressions en cascade). Il est lancé par `npm test`.

Si le volume existe déjà (base créée avant ce montage), le fichier n'est pas rejoué. Deux possibilités :

```bash
# Base vide ou jetable : recréer les volumes (efface la base ET les fichiers envoyés)
sudo docker compose down -v
sudo docker compose up -d --build --wait

# Base à conserver : exécuter le schéma une fois à la main
sudo docker compose exec -T db psql -U postgres -d carnet -v ON_ERROR_STOP=1 < apps/api/migrations/001_init.sql
```

## Intégration continue

`.github/workflows/ci.yml` tourne sur chaque pull request et sur chaque push sur `main`. Les étapes s'arrêtent à la première erreur :

1. `npm ci` : installe exactement les versions de `package-lock.json` ;
2. `npm run typecheck` : le build ne vérifie pas les types, c'est cette étape qui le fait ;
3. `npm test` : tests et seuil de couverture à 100 %, avec un service PostgreSQL 16 disponible (`DATABASE_URL`) ;
4. `npm run build` : le bundle de production doit se construire ;
5. `npm run check-deps` : aucune dépendance hors liste.

## Dépendances autorisées

Le projet n'a droit qu'à une liste fermée de dépendances npm : `typescript`, `@types/node`, `rolldown`, `vitest`, `@vitest/coverage-v8`, `tsx`, `pg`, `@types/pg`, `bcryptjs`, `@types/bcryptjs`, `jsonwebtoken`, `@types/jsonwebtoken`. Les paquets internes `@carnet/*` sont toujours acceptés.

`scripts/check-deps.ts` lit le `package.json` racine et celui de chaque workspace, liste tous les paquets hors liste, puis s'arrête avec le code 1 s'il en a trouvé. La CI le lance sur chaque PR. Pour autoriser un nouveau paquet, il faut l'accord du formateur, puis l'ajouter à la liste dans ce script.

## Directive de suppression d'erreur

Le dépôt contient **une seule** directive de suppression d'erreur TypeScript, dans un test : le `// @ts-expect-error` de `packages/framework/test/http/validate.test.ts` (test « refuse à la compilation un contrôleur qui attend un autre corps »). Aucun `@ts-ignore` ni `@ts-nocheck` n'est utilisé.

**Ce que le test vérifie.** Quand une route déclare un schéma de corps, le contrôleur reçoit le type que ce schéma produit (`{ title, visibility }`). Le test déclare un contrôleur qui attend un autre corps (`{ price: number }`) et vérifie que `Route.post(...)` **refuse de compiler** cette association. C'est une garantie du framework : un contrôleur ne peut pas lire un champ que la validation n'a pas vérifié.

**Pourquoi une directive.** Une erreur de compilation ne se teste pas avec `expect` : il faut écrire le code faux et vérifier que TypeScript le rejette. `@ts-expect-error` fait exactement cela, et il est plus strict que `@ts-ignore` :

- la ligne fautive produit bien une erreur : la directive l'attend, `npm run typecheck` passe ;
- si un changement du framework faisait accepter ce contrôleur, la ligne ne produirait plus d'erreur et la directive deviendrait **elle-même** une erreur (« Unused '@ts-expect-error' directive ») : `npm run typecheck` échouerait, donc la CI aussi.

La directive ne cache donc aucun défaut de typage du code livré : elle transforme une garantie de type en test qui échoue si la garantie disparaît. Elle ne concerne qu'un fichier de test, qui n'entre pas dans le build de production.

## Les deux casts du code livré

Le code du framework et de l'app ne contient que **deux** assertions de type `as`, toutes deux dans le framework. Aucune n'est dans `apps/api`.

### `validation/object.ts` : l'objet validé

`return ok(output as ObjectOutput<S>);`

**Pourquoi il est sûr.** `v.object(shape)` valide chaque clé du `shape` avec son propre schéma, dans une boucle. Une clé n'est écrite dans `output` que si sa validation a réussi, et si une seule clé échoue, la fonction renvoie la liste des erreurs au lieu de `output`. Arrivé au `return ok(...)`, `output` contient donc exactement une valeur validée pour chaque clé du `shape`, ce que décrit `ObjectOutput<S>`.

**Pourquoi TypeScript ne peut pas le prouver seul.** `output` est construit clé par clé à partir d'un objet vide. TypeScript ne suit pas une boucle sur les clés d'un type générique `S` : il ne sait pas qu'après la boucle, toutes les clés sont présentes avec le bon type. Sans cast, il faudrait typer `output` comme `ObjectOutput<S>` dès le départ, ce qui serait faux (l'objet est vide), ou écrire une fonction différente pour chaque forme d'objet.

Les tests de `packages/framework/test/validation/object.test.ts` vérifient que l'objet renvoyé contient les clés validées et seulement elles (les clés non déclarées sont retirées).

### `http/controller.ts` : l'appel du contrôleur

`const call = controller as (ctx: Context) => unknown;`

**Pourquoi il est sûr.** Une route déclare un contrôleur typé pour ses paramètres et son corps (par exemple `Controller<{ journeyId: string }, UpdateJourneyBody>` pour `PATCH /journeys/{journeyId}`). Le registre des routes range tous ces contrôleurs dans une même liste, sous un type commun qui oublie ces détails. À l'exécution, `runController` n'appelle un contrôleur qu'avec le contexte que le routeur a construit pour **sa** route : paramètres extraits du chemin de cette route, corps validé par le schéma de cette route. Le contexte reçu est donc bien celui que le contrôleur attend.

**Pourquoi TypeScript ne peut pas le prouver seul.** Le lien entre une route et son contrôleur est fait à la déclaration (`Route.post(...)`, où TypeScript vérifie bien les types), puis perdu quand le contrôleur est rangé dans le registre avec les autres. Le garder demanderait un type différent par route dans le registre.

Ce cast ne concerne que l'entrée du contrôleur. Sa sortie n'est pas supposée correcte : `isHttpResponse()` vérifie à l'exécution que le contrôleur a bien renvoyé une réponse, et un contrôleur bogué produit une 500.

## Build de production

`rolldown.config.ts` part de `apps/api/src/main.ts` et produit un seul fichier ESM, `dist/main.js`, avec sa sourcemap.

**Inclus dans le bundle** : le code de l'API et le framework `@carnet/framework`, importé depuis ses sources TypeScript. Le framework n'est jamais publié séparément, donc il est toujours bundlé.

**Laissés en dehors (`external`)** : `pg`, `bcryptjs` et `jsonwebtoken`. Ce sont les seules dépendances npm de production autorisées. Elles sont installées dans l'image Docker avec `npm ci --omit=dev`. Pourquoi ce choix plutôt que tout bundler :

- `pg` charge certains modules de façon dynamique, ce qui se bundle mal ;
- les versions installées restent visibles dans `package-lock.json` et vérifiables par `npm audit` ;
- le bundle reste petit et lisible, puisqu'il ne contient que notre code.

**Le build ne vérifie pas les types** : rolldown retire les annotations TypeScript sans les contrôler. La CI lance donc `npm run typecheck` avant `npm run build`.

Pour tester le bundle en local :

```bash
npm run build
npm start          # avec un .env valide, sinon l'API refuse de démarrer
```