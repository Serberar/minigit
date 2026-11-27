# Imagen de Minigit. Sin dependencias de npm en producción: Node 24 ejecuta TypeScript directamente.
FROM node:24-bookworm-slim

# git (y git-lfs) para los repositorios, curl para los hooks y ssh para remotos por SSH.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git git-lfs curl ca-certificates openssh-client \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY web ./web
COPY scripts/backup.ts scripts/restore.ts ./scripts/
COPY minigit-entrypoint.sh /usr/local/bin/minigit-entrypoint.sh
RUN chmod 755 /usr/local/bin/minigit-entrypoint.sh

# Escucha en todas las interfaces (detrás del proxy de la plataforma), datos en el disco persistente.
# El puerto lo da la plataforma en PORT (Render usa 10000 por defecto).
ENV NODE_ENV=production \
    MINIGIT_HOST=0.0.0.0 \
    MINIGIT_DATA_DIR=/var/data \
    MINIGIT_TRUST_PROXY=1 \
    PORT=10000
EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

ENTRYPOINT ["minigit-entrypoint.sh"]
CMD ["node", "src/main.ts"]
