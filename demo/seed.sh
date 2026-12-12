#!/usr/bin/env bash
# Données de démonstration (DB-04), créées en passant par l'API : chaque appel traverse
# le routage, l'authentification, la validation et le Query Builder, comme en vrai.
#
#   DEMO_PASSWORD='...' bash demo/seed.sh                      # contre la production
#   DEMO_PASSWORD='...' API=http://localhost:3000 bash demo/seed.sh   # en local
#
# Le mot de passe des comptes de démo n'est écrit nulle part dans le dépôt.
# Le script s'arrête sans rien créer si Alice a déjà des carnets (pas de doublons).
# Besoin de : bash, curl, jq, python3.
set -euo pipefail

API="${API:-https://carnet.lenapignolet.fr}"
B="$API/v1"
: "${DEMO_PASSWORD:?Donner le mot de passe des comptes de démo : DEMO_PASSWORD=... bash demo/seed.sh}"
[ "${#DEMO_PASSWORD}" -ge 8 ] || { echo "DEMO_PASSWORD doit faire au moins 8 caractères"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# ─── Petites images PNG générées à la volée (aucun binaire dans le dépôt) ──────

python3 - "$TMP" <<'EOF'
import sys, zlib, struct
def png(path, w, h, top, bottom):
    rows = b""
    for y in range(h):
        t = y / (h - 1)
        px = bytes(round(a + (b - a) * t) for a, b in zip(top, bottom))
        rows += b"\x00" + px * w
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))
out = sys.argv[1]
png(f"{out}/lisbonne.png", 480, 270, (255, 183, 77), (66, 135, 245))   # coucher de soleil sur le Tage
png(f"{out}/alfama.png",   480, 270, (250, 230, 200), (200, 80, 60))   # toits de l'Alfama
png(f"{out}/bruxelles.png", 480, 270, (120, 120, 140), (230, 200, 90)) # pavés et gaufres
png(f"{out}/avatar.png",   128, 128, (180, 120, 255), (90, 200, 180))
EOF

# ─── Aides ──────────────────────────────────────────────────────────────────

# Appel JSON. Échoue (et affiche la réponse) si le statut n'est pas celui attendu.
call() { # méthode chemin statut_attendu [jeton] [corps_json]
  local method=$1 path=$2 expected=$3 token=${4:-} body=${5:-}
  local args=(-s -o "$TMP/out" -w '%{http_code}' -X "$method" "$B$path")
  [ -n "$token" ] && args+=(-H "authorization: Bearer $token")
  [ -n "$body" ] && args+=(-H 'content-type: application/json' -d "$body")
  local code; code=$(curl "${args[@]}")
  if [ "$code" != "$expected" ]; then
    echo "ÉCHEC $method $path : $code (attendu $expected)" >&2; cat "$TMP/out" >&2; echo >&2; exit 1
  fi
  cat "$TMP/out"
}

# Appel multipart (carnet avec couverture, étape avec photo).
form() { # chemin jeton champs...
  local path=$1 token=$2; shift 2
  local args=(-s -o "$TMP/out" -w '%{http_code}' -X POST "$B$path" -H "authorization: Bearer $token")
  for f in "$@"; do args+=(-F "$f"); done
  local code; code=$(curl "${args[@]}")
  if [ "$code" != 201 ]; then
    echo "ÉCHEC POST $path : $code" >&2; cat "$TMP/out" >&2; echo >&2; exit 1
  fi
  jq -r .id "$TMP/out"
}

# Inscription (201, ou 409 si le compte existe déjà), puis connexion : renvoie le jeton.
account() { # email nom
  local body; body=$(jq -n --arg e "$1" --arg p "$DEMO_PASSWORD" --arg n "$2" '{email:$e,password:$p,displayName:$n}')
  local code; code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$B/auth/register" -H 'content-type: application/json' -d "$body")
  case $code in 201|409) ;; *) echo "ÉCHEC inscription $1 : $code" >&2; exit 1 ;; esac
  call POST /auth/login 200 "" "$(jq -n --arg e "$1" --arg p "$DEMO_PASSWORD" '{email:$e,password:$p}')" | jq -r .token
}

comment() { # jeton carnet texte
  call POST "/journeys/$2/comments" 201 "$1" "$(jq -n --arg c "$3" '{content:$c}')" | jq -r .id
}

# ─── Comptes ────────────────────────────────────────────────────────────────

echo "API : $API"
call GET /status 200 >/dev/null

ALICE=$(account alice@carnet.demo "Alice")
BOB=$(account bob@carnet.demo "Bob")
account chloe@carnet.demo "Chloé (admin)" >/dev/null
ALICE_ID=$(call GET /me 200 "$ALICE" | jq -r .id)
echo "comptes : alice, bob, chloe (@carnet.demo)"

if [ "$(call GET "/journeys?author=$ALICE_ID" 200 "$ALICE" | jq -r .total)" != 0 ]; then
  echo "Alice a déjà des carnets : données de démo déjà en place, rien n'est créé."
  exit 0
fi

curl -s -o /dev/null -X PUT "$B/me/avatar" -H "authorization: Bearer $ALICE" -F "avatar=@$TMP/avatar.png;type=image/png"

# ─── Carnets d'Alice ────────────────────────────────────────────────────────

LISBONNE=$(form /journeys "$ALICE" \
  "title=Lisbonne en cinq jours" \
  "summary=Tramway 28, pastéis de nata et coucher de soleil depuis le Miradouro da Senhora do Monte." \
  "visibility=public" "cover=@$TMP/lisbonne.png;type=image/png")
form "/journeys/$LISBONNE/steps" "$ALICE" "title=Arrivée à Baixa" "description=Check-in près de la place du Commerce, première ginjinha." "position=1" "date=2026-05-01" >/dev/null
form "/journeys/$LISBONNE/steps" "$ALICE" "title=L'Alfama à pied" "description=Ruelles, azulejos et le château Saint-Georges." "position=2" "date=2026-05-02" "photo=@$TMP/alfama.png;type=image/png" >/dev/null
BELEM=$(form "/journeys/$LISBONNE/steps" "$ALICE" "title=Belém" "description=La tour, le monastère des Hiéronymites et les pastéis d'origine." "position=3" "date=2026-05-03")

SECRET=$(form /journeys "$ALICE" \
  "title=Japon 2027 (en préparation)" "summary=Liste d'idées, pas encore partagée." "visibility=private")
form "/journeys/$SECRET/steps" "$ALICE" "title=Tokyo" "description=Quartiers à voir : Asakusa, Shimokitazawa." "position=1" >/dev/null

PORTO=$(form /journeys "$ALICE" \
  "title=Porto, un week-end" "summary=Les caves de Gaia et le pont Dom-Luís." "visibility=public")
form "/journeys/$PORTO/steps" "$ALICE" "title=Ribeira" "position=1" "date=2026-06-13" >/dev/null

# ─── Carnets de Bob ─────────────────────────────────────────────────────────

BRUXELLES=$(form /journeys "$BOB" \
  "title=Week-end à Bruxelles" "summary=Grand-Place, BD et gaufres." "visibility=public" "cover=@$TMP/bruxelles.png;type=image/png")
form "/journeys/$BRUXELLES/steps" "$BOB" "title=Grand-Place" "position=1" "date=2026-03-14" >/dev/null
form "/journeys/$BRUXELLES/steps" "$BOB" "title=Parcours BD" "description=Tintin, Gaston et les fresques du centre." "position=2" "date=2026-03-15" >/dev/null

ISLANDE=$(form /journeys "$BOB" "title=Islande (brouillon)" "visibility=private")

# ─── Commentaires ───────────────────────────────────────────────────────────

comment "$BOB" "$LISBONNE" "Superbe itinéraire, je note Belém pour cet été !" >/dev/null
comment "$ALICE" "$LISBONNE" "Merci Bob ! Va aussi voir le LX Factory le dimanche." >/dev/null
TO_DELETE=$(comment "$BOB" "$LISBONNE" "Petite question : vous avez pris le Lisboa Card ?")
comment "$ALICE" "$BRUXELLES" "Le parcours BD me fait envie, tu as une carte ?" >/dev/null

# ─── Résumé ─────────────────────────────────────────────────────────────────

cat <<EOF

Données de démo créées.

  Carnet public d'Alice, 3 étapes, 3 commentaires : $LISBONNE   (Lisbonne)
  Carnet privé d'Alice (404 pour Bob)            : $SECRET   (Japon)
  Autre carnet public d'Alice                    : $PORTO   (Porto)
  Carnet public de Bob, 2 étapes                 : $BRUXELLES   (Bruxelles)
  Carnet privé de Bob                            : $ISLANDE   (Islande)
  Étape « Belém » (3e, à remonter en 1re)        : $BELEM
  Commentaire de Bob à supprimer en démo         : $TO_DELETE

À reporter en haut de demo/demo.http :
  @lisbonne = $LISBONNE
  @secret = $SECRET
  @bruxelles = $BRUXELLES
  @stepBelem = $BELEM
  @commentToDelete = $TO_DELETE

Reste à faire sur le serveur (ni l'API ni ce script ne peuvent donner le rôle admin) :
  cd /var/www/carnet && sudo docker compose exec -T db psql -U postgres -d carnet -v ON_ERROR_STOP=1 -c "
  UPDATE users SET role = 'admin' WHERE email = 'chloe@carnet.demo';
  INSERT INTO tags (name) VALUES ('portugal'), ('city-trip'), ('belgique') ON CONFLICT (name) DO NOTHING;
  INSERT INTO journey_tags (journey_id, tag_id)
    SELECT j, t.id FROM (VALUES ($LISBONNE, 'portugal'), ($LISBONNE, 'city-trip'), ($PORTO, 'portugal'),
                                ($BRUXELLES, 'belgique'), ($BRUXELLES, 'city-trip')) AS v(j, name)
    JOIN tags t ON t.name = v.name
  ON CONFLICT DO NOTHING;"
EOF
