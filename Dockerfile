FROM node:22-alpine AS base
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY supabase/ ./supabase/
COPY SPEC.md ./

FROM base AS test
RUN npm run typecheck && npm test

FROM base AS dev
EXPOSE 3000
CMD ["npm", "run", "dev"]

FROM test AS builder
ARG SUPABASE_URL=""
ARG SUPABASE_KEY=""
RUN npm run build
CMD ["cp", "-r", "dist/.", "/out/"]
