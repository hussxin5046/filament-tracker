# The always-on printer control service: lets Claude command the printers on this network, from any device.
# Separate from the bridge, which can only read them.
# Build from the repository root:  docker build -f printer-mcp/Dockerfile -t wrkbench-printer-control .
# It is normally started with one of the compose files in printer-mcp/docker. See docs/wiki/Printer-control-in-Docker.md
FROM node:22-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY protocol/package.json protocol/
COPY bridge/package.json bridge/
COPY printer-mcp/package.json printer-mcp/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --ignore-scripts --workspace printer-mcp --workspace protocol --include-workspace-root
COPY protocol protocol
COPY bridge/src bridge/src
COPY server/src/integrations server/src/integrations
COPY printer-mcp printer-mcp
RUN npm run build -w printer-mcp

FROM node:22-slim
ENV NODE_ENV=production \
    WRKBENCH_PRINTER_MCP_DIR=/data
# Its settings, sign-ins and sliced files live here: mount a folder so they survive an update.
RUN mkdir /data && chown node:node /data
VOLUME /data
COPY --from=build /src/printer-mcp/dist/cli.cjs /app/cli.cjs
USER node
EXPOSE 8930
HEALTHCHECK --interval=30s --start-period=5s CMD ["node", "-e", "fetch('http://127.0.0.1:8930/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node", "/app/cli.cjs"]
CMD ["serve"]
