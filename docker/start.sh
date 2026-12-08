#!/bin/sh
# Starts Roadie in the container (Dockerfile).
#
# Band site: with LITESTREAM_REPLICA_URL set (for example gcs://pigeons-roadie/band.db),
# the band's database is restored from Cloud Storage before Roadie starts, if
# there's a copy there, and every change after that streams back to the bucket
# within about a second. Cloud Run can stop the container whenever it likes;
# the next start picks up where the bucket left off. Keep max instances at 1:
# two copies writing one database would trip over each other.
#
# Demo: LITESTREAM_REPLICA_URL is unset and Roadie just starts.
set -e
SERVER="node --disable-warning=ExperimentalWarning src/server.ts"

if [ -n "$LITESTREAM_REPLICA_URL" ]; then
  DB="${ROADIE_DB:-data/band.db}"
  mkdir -p "$(dirname "$DB")"
  litestream restore -if-db-not-exists -if-replica-exists -o "$DB" "$LITESTREAM_REPLICA_URL"
  exec litestream replicate -exec "$SERVER" "$DB" "$LITESTREAM_REPLICA_URL"
fi

exec $SERVER
