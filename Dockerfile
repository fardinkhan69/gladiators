FROM node:22.18-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY drizzle ./drizzle
COPY scripts/migrate.ts ./scripts/migrate.ts
COPY tsconfig.json ./
EXPOSE 3000
CMD ["node", "--no-warnings", "src/server.ts"]
