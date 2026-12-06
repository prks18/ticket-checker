# ---- build the dashboard ----
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY web ./web
COPY server/types.ts ./server/types.ts
RUN npm run build

# ---- run ----
# The server uses only Node built-ins, so the runtime image needs no node_modules.
FROM node:24-slim
WORKDIR /app
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/data/watcher.db
COPY package.json ./
COPY server ./server
COPY --from=build /app/web/dist ./web/dist
# SQLite database lives on a mounted volume so rules survive restarts and deploys.
VOLUME /data
EXPOSE 3000
CMD ["node", "server/index.ts"]
