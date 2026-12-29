# One service: the API serves the built site, /embed.js, link previews, badges and the RPC proxy.
FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/embed/package.json packages/embed/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY . .
# Build-time settings of the site. They end up in public JavaScript: never put a secret here.
ARG VITE_NETWORK=mainnet
ARG VITE_RPC_PROXY=1
ARG VITE_WALLETCONNECT_PROJECT_ID=
# The jar of whoever runs the site, offered after a paid beer once it is verified by VITE_HOST_VERIFIED
# (a domain, or github.com/org/repo). Leave empty to offer nothing.
ARG VITE_HOST_JAR=
ARG VITE_HOST_NAME=
ARG VITE_HOST_VERIFIED=
ENV VITE_NETWORK=$VITE_NETWORK VITE_RPC_PROXY=$VITE_RPC_PROXY VITE_WALLETCONNECT_PROJECT_ID=$VITE_WALLETCONNECT_PROJECT_ID \
    VITE_HOST_JAR=$VITE_HOST_JAR VITE_HOST_NAME=$VITE_HOST_NAME VITE_HOST_VERIFIED=$VITE_HOST_VERIFIED
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production WEB_DIST=/app/apps/web/dist PORT=8787
COPY --from=build /app /app
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start", "-w", "@tipjar/api"]
