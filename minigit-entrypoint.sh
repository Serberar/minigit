#!/bin/sh
# Arranque del contenedor: deja la carpeta de datos (el disco persistente) en manos del usuario sin
# privilegios `node` y ejecuta Minigit como ese usuario. Node pasa a ser el proceso principal, así recibe
# directamente el SIGTERM con el que la plataforma para el servicio.
set -e
DATA="${MINIGIT_DATA_DIR:-/var/data}"
mkdir -p "$DATA"
if [ "$(id -u)" = "0" ]; then
  # Solo si hace falta: con muchos repositorios, cambiar el dueño de todo en cada arranque sería lento.
  if [ "$(stat -c %U "$DATA")" != "node" ]; then
    chown -R node:node "$DATA"
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
