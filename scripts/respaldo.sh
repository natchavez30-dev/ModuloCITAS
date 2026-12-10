#!/bin/bash
# Respaldo de la base de datos (el plan gratuito de Supabase NO hace respaldos automáticos).
# Uso:  DATABASE_URL='postgresql://postgres.xxxx:CONTRASEÑA@aws-0-...pooler.supabase.com:5432/postgres' ./scripts/respaldo.sh
# Genera respaldos/citas_AAAA-MM-DD.sql.gz y conserva los últimos 30. Requiere pg_dump instalado.
set -euo pipefail
: "${DATABASE_URL:?Falta DATABASE_URL (Supabase > Connect > Session pooler)}"
mkdir -p respaldos
pg_dump "$DATABASE_URL" --no-owner --no-privileges --schema=public --schema=auth --data-only --column-inserts | gzip > "respaldos/citas_$(date +%F).sql.gz"
ls -1t respaldos/citas_*.sql.gz | tail -n +31 | xargs -r rm --
echo "Respaldo listo en respaldos/ (guárdalo en un lugar seguro: contiene datos de usuarios)."
