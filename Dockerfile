# syntax=docker/dockerfile:1
# Gitumi · MIT License

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /src
RUN npm install -g pnpm@12.23.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json ./web/
RUN pnpm --filter @gitumi/web install --frozen-lockfile
COPY web/index.html web/admin.html web/vite.config.ts web/tsconfig.json ./web/
COPY web/src/ ./web/src/
COPY shared/ ./shared/
COPY tools/assets.mjs ./tools/
COPY LICENSE THIRD_PARTY_NOTICES.txt ./
RUN pnpm build

FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS server
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/gitumi/ ./cmd/gitumi/
COPY internal/server/ ./internal/server/
COPY web/embed.go ./web/
COPY --from=web /src/web/dist ./web/dist
ARG TARGETOS
ARG TARGETARCH
RUN mkdir /data && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -buildvcs=false -trimpath -ldflags="-s -w" -o /gitumi ./cmd/gitumi

FROM scratch
LABEL org.opencontainers.image.title="Gitumi" \
      org.opencontainers.image.description="A web feed for public GitHub pull requests and GitLab merge requests" \
      org.opencontainers.image.source="https://github.com/im10furry-zh/gitumi" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.licenses="MIT"
COPY --from=server /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=server /gitumi /gitumi
COPY --from=server --chown=65532:65532 /data /data
COPY config/gitlab.com.yaml /etc/gitumi/gitlab.com.yaml
ENV GITUMI_ADDR=0.0.0.0:8787 GITUMI_DB=/data/gitumi.db GITUMI_SOURCES=/etc/gitumi/gitlab.com.yaml
USER 65532:65532
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 CMD ["/gitumi", "healthcheck"]
ENTRYPOINT ["/gitumi"]
