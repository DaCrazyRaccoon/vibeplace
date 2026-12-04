# vibeplace template share service: one Node.js file, no packages.
FROM node:22-alpine
ENV NODE_ENV=production
COPY share/server.mjs /srv/server.mjs
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=5 \
	CMD wget -q -O /dev/null http://127.0.0.1:8787/v1/health || exit 1
CMD ["node", "/srv/server.mjs"]
