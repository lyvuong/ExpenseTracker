# Built from the repository root: docker build -f receipt-reader/Dockerfile .
FROM node:24-slim AS build
WORKDIR /app/receipt-reader
COPY receipt-reader/package.json receipt-reader/package-lock.json ./
RUN npm ci
COPY src/utils ../src/utils
COPY src/types ../src/types
COPY receipt-reader/reader.mjs receipt-reader/vite.config.mjs ./
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/receipt-reader/node_modules ./node_modules
COPY --from=build /app/receipt-reader/dist ./dist
COPY receipt-reader/package.json ./
# 99:100 is nobody:users on Unraid.
USER 99:100
CMD ["node", "dist/reader.js"]
