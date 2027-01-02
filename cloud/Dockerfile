FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.mjs iap.mjs data.mjs tasks.mjs gemini.mjs automatic.mjs discovery.mjs articles.mjs videos.mjs images.mjs card-match.mjs mock.mjs ./
COPY shared/backend/syncCore.ts shared/backend/knowledge.ts shared/backend/repository.ts shared/backend/
COPY shared/src/sync.ts shared/src/master.ts shared/src/conditions.ts shared/src/groundingSuggestion.ts shared/src/
COPY public/ public/
USER node
CMD ["node", "server.mjs"]
