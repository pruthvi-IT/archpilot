# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS runtime
RUN install -d -o 1000 -g 1000 -m 0755 /relay \
    && install -o 1000 -g 1000 -m 0444 /dev/null /relay/.volume-layout \
    && install -d -m 0755 /opt/archpilot
COPY src/docker-worker/diagnostics.ts /opt/archpilot/diagnostics.ts

FROM runtime AS gateway
COPY src/docker-worker/gateway.ts /opt/archpilot/gateway.ts
USER 1000:1000
ENTRYPOINT ["node", "/opt/archpilot/gateway.ts"]

FROM runtime AS worker
ARG TIRION_VERSION=0.5.0.983
ARG TIRION_INSTALLER_SHA256
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gpg git bubblewrap \
    && rm -rf /var/lib/apt/lists/*
RUN test "${#TIRION_INSTALLER_SHA256}" -eq 64 \
    && curl --proto '=https' --tlsv1.2 -fsSL \
      https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh -o /tmp/tirion-install.sh \
    && printf '%s  %s\n' "$TIRION_INSTALLER_SHA256" /tmp/tirion-install.sh | sha256sum --check --strict \
    && HOME=/tmp TIRION_INSTALL_DIR=/opt/tirion/bin sh /tmp/tirion-install.sh \
       --no-app --no-shell-update --version "$TIRION_VERSION" \
    && /opt/tirion/bin/tirion --version \
    && rm /tmp/tirion-install.sh
RUN install -d -m 0700 /canary && printf '%s\n' 'synthetic-private-canary' > /canary/outside.txt \
    && install -d -o 1000 -g 1000 /workspace \
    && install -d -m 0700 -o 1000 -g 1000 /worker-state \
    && test -x /usr/bin/git && test -x /usr/bin/timeout
COPY docker/tirion/settings.toml /opt/archpilot/tirion-settings.toml
COPY src/docker-worker/worker.ts /opt/archpilot/worker.ts
ENV HOME=/worker-state/home TIRION_HOME=/worker-state/tirion TIRION_SETTINGS_PATH=/opt/archpilot/tirion-settings.toml \
    ARCHPILOT_RELAY_MARKER=local-relay-only GIT_CONFIG_NOSYSTEM=1
USER 1000:1000
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/archpilot/worker.ts"]
CMD ["probe", "30"]
