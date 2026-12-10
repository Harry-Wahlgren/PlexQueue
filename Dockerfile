FROM node:24-alpine

WORKDIR /app

# Create persistent SQLite data directory owned by non-root node user
RUN mkdir -p /data && chown -R node:node /data

COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public

USER node

ENV NODE_ENV=production
ENV PORT=3456
ENV DATA_DIR=/data

EXPOSE 3456

VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
