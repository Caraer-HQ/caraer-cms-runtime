#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
  echo "Usage: launch-isolated.sh <source.tgz> <output-directory>" >&2
  exit 2
fi

# This administrator-owned file specifies a locally installed, immutable image.
image=$(cat /etc/caraer/cms-react-builder-image)
case "$image" in
  *@sha256:*) ;;
  *) echo "Use a digest-pinned module builder image." >&2; exit 2 ;;
esac

# A restricted network is needed only for approved npm registry access. A
# credentialless build that uses only platform peers can stay offline.
network=none
if [ -r /etc/caraer/cms-react-builder-network ]; then
  network=$(cat /etc/caraer/cms-react-builder-network)
fi
case "$network" in
  none|caraer-module-registry-only) ;;
  *) echo "Use the isolated module build network." >&2; exit 2 ;;
esac

exec docker run --rm --pull=never --read-only --network "$network" \
  --user "$(id -u):$(id -g)" --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=100 --cpus=2 --memory=1g --tmpfs /tmp:rw,nosuid,nodev,size=256m \
  --mount "type=bind,src=$1,dst=/input.tgz,readonly" \
  --mount "type=bind,src=$2,dst=/output" "$image" /input.tgz /output
