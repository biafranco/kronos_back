FROM quay.io/keycloak/keycloak:26.4.0

ENV KC_DB=postgres

COPY --chown=keycloak:keycloak keycloak/themes/entretempo /opt/keycloak/themes/entretempo

RUN /opt/keycloak/bin/kc.sh build

ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
