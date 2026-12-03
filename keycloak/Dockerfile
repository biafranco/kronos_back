ARG KEYCLOAK_VERSION=26.2.5
FROM quay.io/keycloak/keycloak:${KEYCLOAK_VERSION}

# Build from kronos_back/ so the versioned EntreTempo login theme is included.
COPY --chown=keycloak:keycloak keycloak/themes/entretempo /opt/keycloak/themes/entretempo

# Build the optimized image with:
# docker build -f keycloak/Dockerfile -t entretempo-keycloak .
# (The runtime realm configuration remains managed by the Keycloak operator.)
RUN /opt/keycloak/bin/kc.sh build
