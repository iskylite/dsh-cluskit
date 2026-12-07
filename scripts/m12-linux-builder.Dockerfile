# Build native dependencies; the final release never ships a compiler.
FROM node:24-bookworm-slim
RUN mkdir -p /etc/ssl/certs \
    && node -e "require('node:fs').writeFileSync('/etc/ssl/certs/ca-certificates.crt', require('node:tls').rootCertificates.join('\n')+'\n')" \
    && sed -i s,http://deb.debian.org,https://deb.debian.org,g /etc/apt/sources.list.d/debian.sources \
    && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends g++ make python3 \
    && rm -rf /var/lib/apt/lists/*
# Official Node installs config.gypi/N-API headers; don't download a second copy.
ENV npm_config_nodedir=/usr/local
ENV PYTHON=/usr/bin/python3
RUN set -eu; command -v g++; command -v make; python3 --version; node --version; npm --version; \
    test -f /usr/local/include/node/config.gypi; \
    printf '#include <node_api.h>\nNAPI_MODULE_INIT() { return exports; }\n' >/tmp/toolchain-probe.cc; \
    g++ -shared -fPIC -I/usr/local/include/node /tmp/toolchain-probe.cc -o /tmp/toolchain-probe.node; \
    node -e "if (typeof require('/tmp/toolchain-probe.node') !== 'object') process.exit(1)"; \
    rm /tmp/toolchain-probe.cc /tmp/toolchain-probe.node
WORKDIR /work
