# syntax=docker/dockerfile:1
# Compile the upstream plugin with the admin quota summary embedded. Keep the
# billing implementation and the CPA host unmodified (linux/amd64, glibc).
FROM golang:1.26-bookworm@sha256:3b99e9aac875be108f84977411858dff8155b1ee26f154a4c025139f7b3353ff AS billing
WORKDIR /src
ADD --checksum=sha256:b7f713669fd4e9b0b215c5c2e4d6b5b1a1da3068498324d8d4df894447036d3b https://codeload.github.com/haowang02/cpa-plugin-key-billing/tar.gz/refs/tags/v1.5.5 /tmp/billing.tar.gz
RUN tar -xzf /tmp/billing.tar.gz --strip-components=1 && go mod download && go mod verify
COPY deploy/key-billing/ /tmp/panel/
RUN --network=none git apply /tmp/panel/panel.patch \
 && cp /tmp/panel/provider-quota.* internal/plugin/web/ \
 && go test -mod=readonly ./internal/plugin -run '^TestUITemplateInlinesEveryWebAssetOnce$' \
 && CGO_ENABLED=1 GOAMD64=v1 go build -mod=readonly -buildvcs=false -trimpath -ldflags='-s -w -buildid=' \
      -tags cshared -buildmode=c-shared -o /tmp/cpa-key-billing.so ./cmd/cpa-key-billing

FROM eceasy/cli-proxy-api:v8.1.25@sha256:986a2179688b868a63b9d064fa8c97aa65805fc4ae1aaa5dec3d9ee92b447e50

COPY --chown=0:0 --from=billing /tmp/cpa-key-billing.so /CLIProxyAPI/plugins/cpa-key-billing.so
COPY --from=billing /src/LICENSE /usr/share/doc/cpa-key-billing/LICENSE
RUN mkdir -p /var/lib/vexrim-gateway \
 && chmod 0755 /CLIProxyAPI/plugins/cpa-key-billing.so /CLIProxyAPI/plugins /var/lib/vexrim-gateway
