#!/bin/sh
# Offline launcher for a single reviewed app when the API host has no container runtime.
set -eu

if [ "$#" -ne 2 ] || [ ! -f "$1" ] || [ ! -d "$2" ]; then
  echo "Usage: launch-pilot-systemd.sh <source.tgz> <output-directory>" >&2
  exit 2
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# The API owns the scratch directory. The jailed user can write only through its bind mount.
mkdir -m 0777 "$scratch/output"

systemd-run --quiet --wait --pipe --collect --service-type=exec \
  --property=DynamicUser=yes \
  --property=NoNewPrivileges=yes \
  --property=CapabilityBoundingSet= \
  --property=ProtectSystem=strict \
  --property=ProtectHome=yes \
  --property=InaccessiblePaths=/var/www \
  --property=PrivateTmp=yes \
  --property=PrivateDevices=yes \
  --property=PrivateNetwork=yes \
  --property=IPAddressDeny=any \
  --property=RestrictAddressFamilies=AF_UNIX \
  --property=RestrictNamespaces=yes \
  --property=ProtectProc=invisible \
  --property=ProtectControlGroups=yes \
  --property=ProtectKernelTunables=yes \
  --property=ProtectKernelModules=yes \
  --property=ProtectKernelLogs=yes \
  --property=RestrictSUIDSGID=yes \
  --property=CPUQuota=150% \
  --property=MemoryMax=768M \
  --property=TasksMax=80 \
  --property=RuntimeMaxSec=110 \
  --property="LoadCredential=source.tgz:$1" \
  --property="BindPaths=$scratch/output:/run/caraer-react-output" \
  --setenv=PATH=/opt/caraer/cms-react/node/bin:/usr/bin:/bin \
  --setenv=CARAER_CMS_REACT_OFFLINE=1 \
  /bin/sh -c 'exec /usr/bin/python3 /opt/caraer/cms-react/build/compile-release.py "$CREDENTIALS_DIRECTORY/source.tgz" /run/caraer-react-output'

cp -RP -- "$scratch/output/." "$2/"
