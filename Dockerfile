FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/framework/package.json packages/framework/
COPY apps/api/package.json apps/api/
RUN npm ci
COPY . .
# Pas de typecheck ici : la CI le fait sur chaque PR et main est protégée.
# Sur le VPS (1 Go de RAM, 1 cœur), tsc sature la mémoire et gèle la machine.
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV UPLOAD_DIR=/data/uploads
COPY package.json package-lock.json ./
COPY packages/framework/package.json packages/framework/
COPY apps/api/package.json apps/api/
RUN npm ci --omit=dev && npm cache clean --force \
    && mkdir -p /data/uploads && chown -R node:node /data
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
# Santé (§ 2.12) : /v1/status répond 200 seulement si l'API ET la base répondent.
# 127.0.0.1 et pas localhost : sous Alpine, localhost peut viser ::1 (IPv6), où l'API n'écoute pas.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/v1/status || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]