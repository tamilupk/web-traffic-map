# Web Traffic Map - Docker Image
# Multi-stage build for smaller final image

# DB-IP City Lite (CC BY 4.0). Verify the uncompressed monthly snapshot.
FROM node:24-alpine AS geodata
RUN wget -q -O /city.gz https://download.db-ip.com/free/dbip-city-lite-2026-12.mmdb.gz \
  && gzip -dc /city.gz > /city.mmdb \
  && echo "dc396b232a99182db699de768ac8348556b8c6a4c7c5b2bd50620c521560a9dd  /city.mmdb" | sha256sum -c -

# DB-IP ASN Lite (CC BY 4.0) for unknown network operators.
RUN wget -q -O /asn.gz https://download.db-ip.com/free/dbip-asn-lite-2026-12.mmdb.gz \
  && gzip -dc /asn.gz > /asn.mmdb \
  && echo "c9d3c3f57a9dc394e754094f5ff8d596857066efd4a5a862afe817bc97b98f66  /asn.mmdb" | sha256sum -c -

# Build stage
FROM node:24-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN apk add --no-cache python3 make g++ \
  && npm ci --omit=dev

# Production stage
FROM node:24-alpine

WORKDIR /app

# Runtime healthcheck utility (native dependencies are built in the builder)
RUN apk add --no-cache curl

# Copy node_modules from builder
COPY --from=builder /app/node_modules ./node_modules
COPY --from=geodata /city.mmdb ./city.mmdb
COPY --from=geodata /asn.mmdb ./asn.mmdb
ENV GEO_CITY_DB=/app/city.mmdb
ENV GEO_ASN_DB=/app/asn.mmdb

# Copy application files
COPY package*.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts

# Create directories for data and logs
RUN mkdir -p /data /logs

# Set environment variables
ENV NODE_ENV=production
ENV PORT=30045
ENV DB_PATH=/data/traffic.db
ENV LOG_DIR=/logs

# Expose port
EXPOSE 30045

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD curl -f http://127.0.0.1:30045/health || exit 1

# Start the application
CMD ["node", "src/index.js"]
