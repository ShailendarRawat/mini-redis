# ---- build stage ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime stage (no dev dependencies, no source) ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    MINI_REDIS_AOF=/data/appendonly.aof
COPY package.json ./
COPY --from=build /app/dist ./dist
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 6380
CMD ["node", "dist/server.js"]
