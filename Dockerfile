FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/app/data/krikbuzz.sqlite

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir -p /app/data && chown node:node /app/data

COPY src/ ./src/
COPY public/ ./public/

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/server.js"]
