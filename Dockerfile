# One image for both live sites on Google Cloud Run (README, "Put it online"):
# - the demo (roadie.cloud.run): ROADIE_MODE=demo, the default here. The demo
#   band lives in memory, rebuilt every 6 hours or from its Reset button.
# - the Pigeons' own site: the same image with ROADIE_MODE=band, ALLOWED_EMAILS
#   and LITESTREAM_REPLICA_URL set on that service. Its one database is kept in
#   a Cloud Storage bucket by Litestream, since Cloud Run's disk doesn't last.
# Node 24 runs the TypeScript directly, so there's no build step.
FROM node:24-slim
ENV NODE_ENV=production
ENV ROADIE_MODE=demo
# Where roadie.cloud.run/pigeons sends people: the band's own site.
ENV BAND_URL=https://pigeons.cloud.run
# Chat and web lookups pause for the rest of the UTC day past this much model spend.
# Override with a DAILY_BUDGET_USD variable on the Cloud Run service.
ENV DAILY_BUDGET_USD=2
# The OAuth client for "Sign in with Google" (not a secret). Empty means every request is refused.
ENV GOOGLE_CLIENT_ID=116289251639-ffe062burv6po4v63qqn416q62hi5cgq.apps.googleusercontent.com

# Litestream, for the band site's database. Unused unless LITESTREAM_REPLICA_URL is set.
ADD https://github.com/benbjohnson/litestream/releases/download/v0.3.13/litestream-v0.3.13-linux-amd64.tar.gz /tmp/litestream.tar.gz
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
  && tar -C /usr/local/bin -xzf /tmp/litestream.tar.gz && rm /tmp/litestream.tar.gz

WORKDIR /app
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
# Dev tools (TypeScript) and the large optional embeddings package aren't needed to run.
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

COPY --chown=node:node . .
# Cloud Run sets PORT (8080); config.ts reads it. start.sh adds Litestream when it's configured.
CMD ["sh", "docker/start.sh"]
