#!/usr/bin/env bash
# Arma la rama y los commits del PR sobre un clon del fork.
#
#   ./scripts/preparar-pr.sh /ruta/a/tu/clon/de/atc-backend-challenge
#
# Copia la solucion sobre el clon (sin tocar mock/data/*.json ni yarn.lock) y
# crea los commits ordenados por capa, para que el diff del PR se lea de abajo
# hacia arriba: configuracion, dominio, infraestructura, API, tests, docs.
set -euo pipefail

DESTINO="${1:-}"
ORIGEN="$(cd "$(dirname "$0")/.." && pwd)"
RAMA="${RAMA:-feat/optimizacion-disponibilidad}"

if [[ -z "$DESTINO" || ! -d "$DESTINO/.git" ]]; then
  echo "Uso: $0 /ruta/al/clon/del/fork" >&2
  exit 1
fi

cd "$DESTINO"
# La rama SIEMPRE nace de la rama por defecto del fork, sin importar en que
# estado quedo el clon: si naciera del HEAD actual, una corrida previa dejaria
# sus commits apilados y el diff del PR seria un desastre.
git fetch -q origin
BASE="$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')"
BASE="${BASE:-master}"
git rev-parse --verify -q "origin/$BASE" >/dev/null || BASE=main
echo "==> base: origin/$BASE ($(git rev-parse --short "origin/$BASE"))"
git checkout -q -B "$RAMA" "origin/$BASE"

# yarn.lock corresponde al package.json original y quedaria inconsistente.
rm -f yarn.lock

echo "==> copiando la solucion"
rsync -a --delete \
  --exclude '.git/' \
  --exclude 'node_modules/' \
  --exclude 'dist/' \
  --exclude 'coverage/' \
  --exclude 'mock/data/*.json' \
  --exclude 'package-lock.json' \
  "$ORIGEN"/ "$DESTINO"/

# Se usan pathspecs de git (incluido :(glob)) en vez de expansion del shell:
# macOS trae bash 3.2, que no soporta `shopt -s globstar`.
commit () {
  local mensaje="$1"; shift
  for ruta in "$@"; do
    git add -A -- "$ruta" >/dev/null 2>&1 || true
  done
  if ! git diff --cached --quiet; then
    git commit -q -m "$mensaje"
    echo "  ✓ $mensaje"
  fi
}

echo "==> creando commits"
commit "chore: node 20, Redis en docker-compose y dependencias de la solucion" \
  package.json Dockerfile docker-compose.yml tsconfig.json tsconfig.build.json \
  nest-cli.json cucumber.js .eslintrc.js .prettierrc .nvmrc .npmrc .gitignore \
  .dockerignore .gitattributes scripts yarn.lock

commit "feat(domain): completar modelos y agregar puertos de cache e invalidacion" \
  src/domain/model src/domain/ports src/domain/events src/domain/commands \
  src/config

commit "feat(cache): L1 columnar (SoA) sobre ArrayBuffer y L2 Redis con indices inversos" \
  'src/infrastructure/cache/cache-keys.ts' \
  'src/infrastructure/cache/soa-slot-store.ts' \
  'src/infrastructure/cache/entity-l1.cache.ts' \
  'src/infrastructure/cache/in-memory-cache.adapter.ts' \
  'src/infrastructure/cache/redis-cache.adapter.ts' \
  'src/infrastructure/cache/invalidation.bus.ts' \
  'src/infrastructure/cache/cache-invalidator.service.ts'

commit "feat(resilience): rate limiter de ventana deslizante, circuit breaker y single-flight" \
  ':(glob)src/infrastructure/resilience/*.ts' src/shared/concurrency.ts

commit "feat(client): decoradores de cache y resiliencia sobre el puerto de ATC" \
  ':(glob)src/infrastructure/clients/*.ts'

commit "feat(domain): paralelismo acotado e invalidacion dirigida por eventos" \
  ':(glob)src/domain/handlers/*.ts'

commit "feat(api): controllers, warm-up de fondo, /metrics y cableado del modulo" \
  src/infrastructure/controllers src/infrastructure/warmup \
  src/app.module.ts src/main.ts

commit "test: unitarios con reloj inyectado, casos de uso en Gherkin y e2e" \
  ':(glob)src/**/*.spec.ts' features test

commit "perf: benchmarks reproducibles, verificacion contra /test y graficos" \
  bench docs/graficos docs/benchmark-resultado.txt

commit "docs: SOLUCION, DECISIONES por archivo y descripcion del PR" \
  README.md SOLUCION.md PULL_REQUEST.md ':(glob)docs/*.md' mock/LEEME.md

# Red de seguridad: si algo quedo afuera, el PR saldria incompleto.
SUELTOS="$(git status --porcelain --untracked-files=all | grep -v '^?? node_modules/' || true)"
if [[ -n "$SUELTOS" ]]; then
  echo
  echo "ERROR: quedaron archivos sin commitear:" >&2
  echo "$SUELTOS" >&2
  exit 1
fi

echo
echo "Listo. Commits creados:"
git --no-pager log --oneline -12
echo
echo "Siguiente paso:"
echo "  git push -u origin $RAMA"
echo "  y abrir el PR contra abonifacio/alquilatucancha-backend-challenge"
echo "  usando el contenido de PULL_REQUEST.md como descripcion."
