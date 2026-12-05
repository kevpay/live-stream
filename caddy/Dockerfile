# Caddy with the layer4 module (github.com/mholt/caddy-l4), which lets the
# HTTPS listener on :443 hand TLS connections for the ingest hostname (SNI)
# to MediaMTX's RTMP server, while everything else stays the normal website.
#
# Both versions are pinned. When changing either, also change the image tag
# in compose.yaml so that servers build the new image.
ARG CADDY_VERSION=2.11.9
ARG CADDY_L4_VERSION=v0.1.3

FROM caddy:${CADDY_VERSION}-builder-alpine AS builder
ARG CADDY_VERSION
ARG CADDY_L4_VERSION
RUN xcaddy build v${CADDY_VERSION} --with github.com/mholt/caddy-l4@${CADDY_L4_VERSION}

FROM caddy:${CADDY_VERSION}-alpine
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
