FROM grafana/k6:2.4.0 AS k6
FROM node:26-bookworm
COPY --from=k6 /usr/bin/k6 /usr/local/bin/k6
WORKDIR /app
COPY package.json ./
COPY src/main ./src/main
COPY src/test/fixtures/registry.js ./src/test/fixtures/
COPY src/test/k6/*.js ./src/test/k6/
USER node
ENTRYPOINT ["node", "src/test/k6/run.js"]
