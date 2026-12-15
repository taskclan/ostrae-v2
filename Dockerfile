# Ostrae v2 as one image, for Taskclan Cloud.
#
# Taskclan Cloud runs a single container per app and builds it from this
# Dockerfile on a GitHub runner. Penpot ships the same app as five images
# (docker/images/); this one builds every module from source and runs the
# frontend (nginx, port 8080), the backend, the exporter and the MCP server
# side by side under docker/cloud/start.sh.
#
# Postgres, Redis and object storage are not in the image: the container's
# disk does not survive a restart, so they come from the environment
# (PENPOT_DATABASE_URI, PENPOT_REDIS_URI, PENPOT_OBJECTS_STORAGE_*). See
# docker/cloud/README.md.

# --- Build -----------------------------------------------------------------
# The public Penpot devenv has every toolchain the build scripts expect
# (JDK, Clojure, Node and pnpm, Rust and emscripten, babashka). Pinned by
# digest; docker/devenv/Dockerfile is unchanged from upstream.
FROM penpotapp/devenv@sha256:58e61934ca16e823da405747e326ad5e828e44519a3e51ff56d414a37332ba52 AS build

ARG OSTRAE_VERSION=ostrae-cloud
# The build runs as root: the devenv's toolchains in /opt (rustup, cargo,
# emsdk) belong to root, and its entrypoint, which hands them to the penpot
# user, does not run during a build. Only this stage runs as root.
ENV HOME=/root \
    NODE_ENV=production \
    JAVA_OPTS="-Xmx6g"

USER root
COPY . /home/penpot/penpot
WORKDIR /home/penpot/penpot

# common's Java sources (app.common.UUIDv8, ...) are compiled once into
# common/target/classes; every Clojure build reads them from there.
RUN set -ex; cd common; clojure -T:build compile

# Each step deletes what it downloaded and compiled before its layer is saved.
# Taskclan Cloud's runner has ~14 GB of disk for the devenv image (7 GB), these
# layers and the final image together; without this the frontend step alone
# leaves ~2 GB (Rust target, node_modules, shadow-cljs cache) and the build
# runs out of space.
RUN set -ex; cd frontend; ./scripts/build "$OSTRAE_VERSION"; \
    mv target/dist /home/penpot/dist-frontend; \
    cd ..; rm -rf frontend/node_modules frontend/.shadow-cljs frontend/target \
      render-wasm/target mcp/node_modules mcp/packages/*/node_modules node_modules \
      /root/.cache /root/.npm /root/.local/share/pnpm /opt/cargo/registry/cache

RUN set -ex; cd backend; ./scripts/build "$OSTRAE_VERSION"; \
    mv target/dist /home/penpot/dist-backend; rm -rf target /root/.cache

RUN set -ex; cd exporter; ./scripts/build "$OSTRAE_VERSION"; \
    mv target /home/penpot/dist-exporter; \
    rm -rf node_modules /root/.cache /root/.npm /root/.local/share/pnpm

RUN set -ex; cd mcp; ./scripts/build; \
    mv dist /home/penpot/dist-mcp; \
    rm -rf node_modules packages/*/node_modules /root/.cache /root/.npm /root/.local/share/pnpm

# A JRE with the modules the backend uses (same list as Dockerfile.backend).
RUN /opt/jdk/bin/jlink \
      --no-header-files --no-man-pages --strip-debug \
      --add-modules java.base,jdk.net,jdk.management,jdk.management.agent,java.se,jdk.compiler,jdk.javadoc,jdk.attach,jdk.unsupported,jdk.jfr,jdk.jcmd \
      --output /opt/jre

# --- Runtime ---------------------------------------------------------------
FROM debian:trixie-slim AS image

ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    DEBIAN_FRONTEND=noninteractive \
    TZ=Etc/UTC \
    JAVA_HOME=/opt/jre \
    PATH=/opt/jre/bin:/opt/node/bin:/opt/imagick/bin:$PATH \
    LD_LIBRARY_PATH=/opt/imagick/lib/deps \
    PLAYWRIGHT_BROWSERS_PATH=/opt/penpot/browsers

# Runtime libraries of the backend (images, fonts) and the exporter
# (Chromium, fonts, poppler), plus nginx.
RUN set -ex; \
    apt-get -qq update; \
    apt-get -qqy --no-install-recommends install \
      bash ca-certificates curl gettext-base tini tzdata nginx \
      python3 python3-tabulate fontconfig fontforge woff-tools woff2 \
      libfontconfig1 libfreetype6 libglib2.0-0 libgomp1 libheif1 libjpeg62-turbo \
      liblcms2-2 libopenjp2-7 libpng16-16 librsvg2-2 libtiff6 libwebp7 \
      libwebpdemux2 libwebpmux3 libxml2 libzip5 libzstd1 \
      xvfb fonts-noto-color-emoji fonts-unifont xfonts-cyrillic xfonts-scalable \
      fonts-liberation fonts-ipafont-gothic fonts-ipafont-mincho fonts-wqy-zenhei \
      fonts-tlwg-loma-otf fonts-freefont-ttf poppler-utils poppler-data \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 \
      libdbus-1-3 libdrm2 libgbm1 libnspr4 libnss3 libpango-1.0-0 libx11-6 \
      libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    ; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/* /etc/nginx/sites-enabled /etc/nginx/conf.d; \
    useradd -U -M -u 1001 -s /bin/false -d /opt/penpot penpot; \
    mkdir -p /opt/penpot /opt/data/assets \
             /etc/nginx/overrides/main.d /etc/nginx/overrides/http.d \
             /etc/nginx/overrides/server.d /etc/nginx/overrides/assets.d \
             /etc/nginx/overrides/location.d

COPY --from=build /opt/jre /opt/jre
COPY --from=build /opt/node /opt/node
COPY --from=penpotapp/imagemagick:7.1.2-32 /opt/imagick /opt/imagick
COPY docker/images/files/imagemagick-policy.xml /opt/imagick/etc/ImageMagick-7/policy.xml

# Frontend, served by nginx with Penpot's own config templates.
COPY --from=build --chown=penpot:penpot /home/penpot/dist-frontend /var/www/app/
COPY docker/images/files/config.js /var/www/app/js/config.js
COPY docker/images/files/nginx.conf.template /tmp/nginx.conf.template
COPY docker/images/files/nginx-resolvers.conf.template /tmp/resolvers.conf.template
COPY docker/images/files/nginx-admin-console-locations.conf.template /tmp/nginx-admin-console-locations.conf.template
COPY docker/images/files/nginx-mcp-locations.conf.template /tmp/nginx-mcp-locations.conf.template
COPY docker/images/files/nginx-security-headers.conf.template /tmp/nginx-security-headers.conf.template
COPY docker/images/files/nginx-mime.types /etc/nginx/mime.types
COPY docker/images/files/nginx-external-locations.conf /etc/nginx/overrides/location.d/external-locations.conf
COPY docker/images/files/nginx-entrypoint.sh /opt/penpot/nginx-entrypoint.sh
RUN if [ -f /var/www/app/csp-script-hashes.txt ]; then \
      mv /var/www/app/csp-script-hashes.txt /etc/nginx/csp-script-hashes.txt; \
    fi

COPY --from=build --chown=penpot:penpot /home/penpot/dist-backend /opt/penpot/backend/
COPY --from=build --chown=penpot:penpot /home/penpot/dist-exporter /opt/penpot/exporter/
COPY --from=build --chown=penpot:penpot /home/penpot/dist-mcp /opt/penpot/mcp/
COPY docker/cloud/start.sh /opt/penpot/start.sh
# The marketing landing page, served on OSTRAE_LANDING_HOST (see start.sh).
COPY landing /opt/penpot/landing

# Production dependencies of the exporter (with its Chromium) and the MCP
# server, installed with the pnpm the build used. The copied app files are
# already owned by penpot (COPY --chown): a recursive chown here would write a
# second copy of them into this layer. pnpm's store and the download caches
# are removed in the same step for the same reason.
RUN set -ex; \
    cd /opt/penpot/exporter && ./setup; \
    cd /opt/penpot/mcp && ./setup; \
    rm -rf /root/.cache /root/.npm /root/.local/share/pnpm; \
    chown -R penpot:penpot /opt/penpot/exporter/node_modules /opt/penpot/mcp/node_modules \
      /opt/penpot/browsers /opt/data /etc/nginx; \
    chown penpot:penpot /opt/penpot /opt/penpot/start.sh /var/www/app /var/www/app/js/config.js; \
    chmod +x /opt/penpot/start.sh

USER penpot:penpot
WORKDIR /opt/penpot
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
CMD ["/opt/penpot/start.sh"]
