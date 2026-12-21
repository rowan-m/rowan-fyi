# Stage 1: Build the Astro application
FROM node:24-alpine AS build
WORKDIR /app

# Copy package files and install dependencies
COPY package*.json .npmrc ./
RUN npm ci

# Copy the rest of the application code and build
COPY . .
RUN npm run build

# Stage 2: Runtime environment
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Copy package files and install production-only dependencies
COPY package*.json .npmrc ./
RUN npm ci --omit=dev --omit=peer --ignore-scripts && npm cache clean --force && rm -rf /root/.npm

# Copy build outputs, server entrypoint, and shared trailing-slash helper
COPY --from=build /app/dist ./dist
COPY --from=build /app/server.mjs ./server.mjs
COPY --from=build /app/src/utils/trailing-slash.ts ./src/utils/trailing-slash.ts

# Set standard environment variables for Cloud Run
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

# Run the Node.js server as a non-root user
USER node
CMD ["node", "./server.mjs"]
