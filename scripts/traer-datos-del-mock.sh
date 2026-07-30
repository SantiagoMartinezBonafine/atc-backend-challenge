#!/usr/bin/env bash
# Los dos JSON con los datos de las zonas (mock/data/*.json) pesan ~96 KB y
# pertenecen al repositorio original del challenge, asi que no se duplican aca.
# Este script los baja del upstream.
set -euo pipefail
BASE="https://raw.githubusercontent.com/GastonJPAZ/atc-backend-challenge/master/mock/data"
DEST="$(cd "$(dirname "$0")/.." && pwd)/mock/data"
mkdir -p "$DEST"
for f in ChIJW9fXNZNTtpURV6VYAumGQOw.json ChIJoYUAHyvmopUR4xJzVPBE_Lw.json; do
  echo "bajando $f"
  curl -fsSL "$BASE/$f" -o "$DEST/$f"
done
echo "listo: $DEST"
