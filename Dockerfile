FROM node:24-bookworm-slim AS web
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal/ internal/
COPY *.go ./
COPY --from=web /src/web/dist/ web/dist/
ENV CGO_ENABLED=0
RUN --mount=type=cache,target=/root/.cache/go-build go test ./... && go build -trimpath -ldflags="-s -w" -o /singboxd .

FROM alpine:3.24
RUN mkdir /data && chown 65532:65532 /data
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /singboxd /usr/local/bin/
COPY LICENSE* NOTICE /usr/share/doc/singboxd/
COPY internal/daemon/LICENSE /usr/share/doc/singboxd/LICENSE.sing-box
USER 65532:65532
WORKDIR /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=4s CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/singboxd"]
CMD ["-config","/config/config.json","-db","/data/singboxd.db"]
