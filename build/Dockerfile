FROM node:24.18.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global --ignore-scripts pnpm@10.33.2
WORKDIR /opt/caraer
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY src ./src
COPY build ./build
ENTRYPOINT ["/usr/bin/python3", "/opt/caraer/build/compile-release.py"]
