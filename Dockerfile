# The live demo's container, for Google Cloud Run (README, "Put it online for demos").
# Node 24 runs the TypeScript directly, so there's no build step. The database
# seeds itself from data/seed on first start; Cloud Run's disk lasts as long as
# the running copy, so every new start is the demo band fresh.
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
# Dev tools (TypeScript) and the large optional embeddings package aren't needed to run.
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

COPY --chown=node:node . .
# Cloud Run sets PORT (8080); config.ts reads it.
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
