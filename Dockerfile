# syntax=docker/dockerfile:1
# Build a self-contained CPA image with the pinned cpa-key-billing plugin.
# Only linux/amd64 is supported because the plugin artifact is linux/amd64.

FROM alpine:3.20 AS plugin-download
ARG PLUGIN_VERSION=1.5.5
ARG PLUGIN_ASSET_SHA256=3537e95b0a7b84cb705e5833da8f43d5b37076c4deeea5de0f7d66a68349b66c
ARG PLUGIN_SO_SHA256=71170e6d6ed2cc8c03a22dad3608202c3cefbf47714b9aaa082f173c5332d8ee

RUN apk add --no-cache curl tar \
 && curl -fsSL --retry 5 --retry-delay 2 \
      -o /tmp/plugin.tar.gz \
      "https://github.com/haowang02/cpa-plugin-key-billing/releases/download/v${PLUGIN_VERSION}/cpa-key-billing_${PLUGIN_VERSION}_linux_amd64.tar.gz" \
 && echo "${PLUGIN_ASSET_SHA256}  /tmp/plugin.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/plugin.tar.gz -C /tmp cpa-key-billing.so \
 && echo "${PLUGIN_SO_SHA256}  /tmp/cpa-key-billing.so" | sha256sum -c -

FROM eceasy/cli-proxy-api:v8.1.25@sha256:986a2179688b868a63b9d064fa8c97aa65805fc4ae1aaa5dec3d9ee92b447e50

COPY --chown=0:0 --from=plugin-download /tmp/cpa-key-billing.so /CLIProxyAPI/plugins/cpa-key-billing.so
RUN mkdir -p /var/lib/vexrim-gateway \
 && chmod 0755 /CLIProxyAPI/plugins/cpa-key-billing.so /CLIProxyAPI/plugins /var/lib/vexrim-gateway
