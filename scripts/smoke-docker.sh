#!/usr/bin/env bash
# Prueba de humo de la imagen de Docker: arranca Minigit como en Render (usuario sin privilegios, disco en
# /var/data, token por variable de entorno), da de alta un espejo, hace un push por HTTP y comprueba que el
# hook avisó al servidor. No necesita credenciales de ninguna plataforma: la réplica falla y eso se comprueba.
#   bash scripts/smoke-docker.sh [imagen]
set -euo pipefail
# En Git Bash (Windows), que no convierta las rutas del contenedor (/var/data...) en rutas de Windows.
export MSYS_NO_PATHCONV=1

IMAGE="${1:-minigit:humo}"
NAME="minigit-humo-$$"
PORT="${SMOKE_PORT:-18080}"
TOKEN="humo-$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
BASE="http://127.0.0.1:${PORT}"
WORK="$(mktemp -d)"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() {
  echo "FALLO: $*" >&2
  docker logs "$NAME" 2>&1 | tail -30 >&2 || true
  exit 1
}

docker build -q -t "$IMAGE" . >/dev/null
docker run -d --name "$NAME" -p "${PORT}:10000" -e MINIGIT_API_TOKEN="$TOKEN" -e MINIGIT_ALLOWED_HOSTS=127.0.0.1 "$IMAGE" >/dev/null

for _ in $(seq 1 60); do
  if curl -fsS "${BASE}/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "${BASE}/healthz" >/dev/null || fail "no responde /healthz"
echo "ok: /healthz"

status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
[ "$(status "${BASE}/api/mirrors")" = "401" ] || fail "la API responde sin token"
[ "$(status -H "Authorization: Bearer ${TOKEN}" "${BASE}/api/mirrors")" = "200" ] || fail "la API no acepta el token"
echo "ok: la API exige el token"

curl -fsS -X POST -H "Authorization: Bearer ${TOKEN}" -H 'Content-Type: application/json' \
  -d '{"name":"humo","targets":[{"platform":"github","remote":"https://github.com/minigit-humo/no-existe.git"},{"platform":"gitlab","remote":"https://gitlab.com/minigit-humo/no-existe.git"}]}' \
  "${BASE}/api/mirrors" >/dev/null || fail "no se pudo crear el espejo"
echo "ok: espejo creado"

git -c init.defaultBranch=main init -q "$WORK/repo"
git -C "$WORK/repo" -c user.name=humo -c user.email=humo@example.com commit -q --allow-empty -m humo
if ! git -C "$WORK/repo" -c credential.helper= push -q "http://minigit:${TOKEN}@127.0.0.1:${PORT}/git/humo.git" main 2>"$WORK/push.log"; then
  cat "$WORK/push.log" >&2
  fail "el push por HTTP falló"
fi
grep -q "Minigit" "$WORK/push.log" || fail "el hook no avisó al servidor (no hay respuesta de Minigit en el push)"
echo "ok: push por HTTP y aviso del hook"

BRANCHES="$(curl -fsS -H "Authorization: Bearer ${TOKEN}" "${BASE}/api/mirrors/humo")"
echo "$BRANCHES" | grep -q '"branch":"main"' || fail "Minigit no registró la rama: $BRANCHES"
echo "ok: la rama está registrada (sin credenciales la réplica queda pendiente, como se espera)"

OWNER="$(docker exec "$NAME" stat -c %U /var/data/repos/humo.git)"
[ "$OWNER" = "node" ] || fail "los datos son de $OWNER, no del usuario sin privilegios"
PID1_USER="$(docker exec "$NAME" sh -c 'stat -c %U /proc/1')"
[ "$PID1_USER" = "node" ] || fail "Minigit se ejecuta como $PID1_USER"
echo "ok: se ejecuta como node y sus datos son de node"

docker logs "$NAME" 2>&1 | grep -q '"event":"started"' || fail "el registro no está en JSON"
docker logs "$NAME" 2>&1 | grep -q "$TOKEN" && fail "el token aparece en el registro"
echo "ok: registro en JSON y sin el token"

docker exec "$NAME" git lfs version >/dev/null || fail "falta git-lfs en la imagen"
echo "ok: git-lfs instalado"

docker stop -t 15 "$NAME" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$NAME")" = "0" ] || fail "no se para de forma ordenada con SIGTERM"
echo "ok: parada ordenada"
echo "Prueba de humo superada"
