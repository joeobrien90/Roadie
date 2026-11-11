# The live demo's container, for Google Cloud Run (README, "Put it online for demos").
# Node 24 runs the TypeScript directly, so there's no build step. The database
# seeds itself from data/seed on first start; Cloud Run's disk lasts as long as
# the running copy, so every new start is the demo band fresh.
FROM node:24-slim
ENV NODE_ENV=production
# The live site only serves the demo band, rebuilt in memory every 6 hours or from
# its Reset button. Your own database stays on your machine.
ENV ROADIE_PUBLIC_DEMO=1
# Chat and web lookups pause for the rest of the UTC day past this much model spend.
# Override with a DAILY_BUDGET_USD variable on the Cloud Run service.
ENV DAILY_BUDGET_USD=2
# The OAuth client for "Sign in with Google" (not a secret). Empty means every request is refused.
ENV GOOGLE_CLIENT_ID=116289251639-ffe062burv6po4v63qqn416q62hi5cgq.apps.googleusercontent.com
WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
# Dev tools (TypeScript) and the large optional embeddings package aren't needed to run.
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

COPY --chown=node:node . .
# Cloud Run sets PORT (8080); config.ts reads it.
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
