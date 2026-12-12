# vibeplace: one image with the built server and the built web app.
# Build context: the repository root (compose.yml does this).

# ---- web app -----------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# Site name and logo are fixed at build time (docs/branding.md). Each instance has
# its own logo folder: branding/ for the default one, instances/<name>/branding/.
ARG BRAND_DIR=branding
COPY ${BRAND_DIR}/ /branding/
ARG BRAND_NAME=vibeplace
# Template share codes: empty = the share service of this stack (same address as
# the site), or the https address of another one (docs/template-sharing.md).
ARG SHARE_SERVICE_ORIGIN=
RUN set -e; \
	if [ -n "$SHARE_SERVICE_ORIGIN" ]; then share="\"$SHARE_SERVICE_ORIGIN\""; else share="window.location.origin"; fi; \
	sed -i "s#\"https://share.example.invalid\"#$share#" src/lib/template-preview.ts; \
	if grep -q "share.example.invalid" src/lib/template-preview.ts; then echo "share address not set" >&2; exit 1; fi; \
	export VITE_API_MODE=real VITE_BRAND_NAME="$BRAND_NAME"; \
	if [ -f /branding/logo.png ]; then \
		cp /branding/logo.png public/brand-logo.png; \
		export VITE_BRAND_LOGO=/brand-logo.png; \
	else \
		export VITE_BRAND_LOGO=/logo-vibeplace-512x512.png; \
	fi; \
	npx tsc -b && npx vite build

# ---- server ------------------------------------------------------------
FROM node:22-alpine AS server
WORKDIR /app
COPY server/package.json server/package-lock.json ./
COPY server/prisma ./prisma
# The development packages stay: the Prisma CLI runs the database migrations
# and tsx runs the operator scripts.
RUN npm ci --no-audit --no-fund --ignore-scripts && npx prisma generate
COPY server/ ./
# The content security policy names the share service: this site, or another address.
ARG SHARE_SERVICE_ORIGIN=
RUN set -e; \
	if [ -n "$SHARE_SERVICE_ORIGIN" ]; then share="$SHARE_SERVICE_ORIGIN"; else share="'self'"; fi; \
	sed -i "s#\"https://share.example.invalid\"#\"$share\"#" src/app.ts; \
	if grep -q "share.example.invalid" src/app.ts; then echo "share address not set" >&2; exit 1; fi; \
	npx tsc
COPY --from=web /web/dist ./frontend
RUN node dist/scripts/precompress-static.js ./frontend

# ---- final image ---------------------------------------------------------
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=server --chown=root:root /app /app
# The canvas archive and the event media are the only folders the server writes to.
RUN mkdir /archive /event-media && chown node:node /archive /event-media
COPY docker/start.sh /start.sh
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --retries=10 --start-period=30s \
	CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1
CMD ["sh", "/start.sh"]
