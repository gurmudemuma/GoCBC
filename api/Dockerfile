# Ethiopian Coffee Export Consortium Blockchain System (CECBS)
# API Gateway Dockerfile

FROM node:24-alpine AS builder

# Install build dependencies for any native packages in the dependency tree.
RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    gcc \
    musl-dev \
    git \
    curl

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./
COPY tsconfig.json ./

# Use the lockfile so production images install the reviewed dependency graph.
RUN npm ci --no-audit --no-fund

# Copy source code
COPY src ./src
COPY scripts ./scripts

# Build TypeScript
RUN npm run build

# Prune dev dependencies
RUN npm prune --omit=dev --no-audit --no-fund

# Production stage
FROM node:24-alpine AS runtime

ENV NODE_ENV=production

# Install tini for proper signal handling.
RUN apk add --no-cache tini

# Set working directory
WORKDIR /app

# Copy package files and the pruned production dependencies from the builder.
COPY package*.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules

# Copy built application from builder
COPY --from=builder --chown=node:node /app/dist ./dist

# Create necessary directories
RUN mkdir -p logs uploads wallet fabric-certs crypto-keys certificates licenses \
    && chown -R node:node /app

# Switch to non-root user
USER node

# Expose port
EXPOSE 3001

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3001/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"

# Start application with tini (or dumb-init if available)
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]
