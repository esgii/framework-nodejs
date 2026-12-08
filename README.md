# Carnet

API de carnets de voyage, construite sur un framework HTTP maison (`packages/framework`).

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