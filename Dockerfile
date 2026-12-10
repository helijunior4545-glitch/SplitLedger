FROM node:24-bookworm AS build
ARG TARGETARCH
WORKDIR /app

# Build the validator from source and verify the pinned compiler download.
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) arch=x86_64; sha=c378acccdaf9533f3375ea623c948d3dcb21f7e8c5ecbb741162c53653470b13 ;; \
      arm64) arch=aarch64; sha=faea24b60ca753c3efe65ff1bd1db62622088575e1702349c5b84a75ab26b4bc ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    asset="aiken-$arch-unknown-linux-musl.tar.gz"; \
    curl -fsSL --retry 3 "https://github.com/aiken-lang/aiken/releases/download/v1.1.24/$asset" -o "/tmp/$asset"; \
    printf '%s  %s\n' "$sha" "/tmp/$asset" | sha256sum -c -; \
    tar -xzf "/tmp/$asset" -C /usr/local/bin --strip-components=1 --wildcards '*/aiken'; \
    rm "/tmp/$asset"

COPY package.json package-lock.json ./
COPY off-chain/package.json off-chain/package-lock.json ./off-chain/
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm ci --prefix off-chain --omit=dev --no-audit --no-fund

COPY on-chain/ ./on-chain/
RUN cd on-chain && aiken check && aiken build

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=8000 NODE_USE_ENV_PROXY=1
WORKDIR /app
RUN groupadd --gid 10001 studio && useradd --uid 10001 --gid 10001 --no-create-home studio
COPY --chown=10001:10001 --from=build /app/node_modules ./node_modules/
COPY --chown=10001:10001 --from=build /app/off-chain/node_modules ./off-chain/node_modules/
COPY --chown=10001:10001 --from=build /app/on-chain/plutus.json ./blueprint/plutus.json
COPY --chown=10001:10001 package.json server.js ./
COPY --chown=10001:10001 lib/ ./lib/
COPY --chown=10001:10001 db/migrations/ ./db/migrations/
COPY --chown=10001:10001 scripts/migrate-ledger.mjs scripts/provision-organization.mjs scripts/validate-live-release.mjs scripts/bootstrap-ledger.mjs scripts/manage-credentials.mjs ./scripts/
COPY --chown=10001:10001 web/ ./web/
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.PORT+'/health/ready',{signal:AbortSignal.timeout(4000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node","server.js"]
