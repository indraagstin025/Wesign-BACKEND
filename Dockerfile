# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS builder

WORKDIR /app

# Build dependencies for native addons (canvas, sharp, bcrypt) and Prisma OpenSSL detection
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    pkg-config \
    libcairo2-dev \
    libpango1.0-dev \
    libjpeg-dev \
    libgif-dev \
    librsvg2-dev \
    libpng-dev \
    openssl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY prisma ./prisma

# Install full dependencies to generate Prisma Client, preserve generated .prisma, then prune devDependencies
RUN npm ci \
  && npx prisma generate --generator client \
  && cp -r node_modules/.prisma /tmp/.prisma \
  && npm prune --omit=dev \
  && rm -rf node_modules/.prisma \
  && mv /tmp/.prisma node_modules/.prisma \
  && npm cache clean --force

FROM node:24-bookworm-slim AS runner

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

# Runtime shared libraries for canvas, PDF/font rendering, TLS certificates, Prisma OpenSSL, and PID 1 signal forwarding
RUN apt-get update && apt-get install -y --no-install-recommends \
    libcairo2 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libjpeg62-turbo \
    libgif7 \
    librsvg2-2 \
    libpng16-16 \
    libfontconfig1 \
    fonts-dejavu-core \
    openssl \
    ca-certificates \
    tini \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node src ./src

# Winston writes rotating/local files into ./logs; ensure writable directories for non-root user
RUN mkdir -p /app/logs /app/temp \
  && chown -R node:node /app/logs /app/temp

USER node

EXPOSE 3000

# Override healthcheck when running the container as the background signing worker (`node src/workers/signingJobRunner.js`)
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const port = process.env.PORT || 3000; fetch('http://127.0.0.1:' + port + '/api/health/ready').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1));"

ENTRYPOINT ["tini", "--"]
CMD ["node", "src/server.js"]
