#!/bin/bash
# Reinicia la base de pruebas local y aplica stubs + migración.
# Requiere PGHOST, PGPORT, PGUSER apuntando a un Postgres de pruebas.
set -e
D="$(cd "$(dirname "$0")/.." && pwd)"
psql -d postgres -q -c "drop database if exists citas" -c "create database citas"
psql -d citas -v ON_ERROR_STOP=1 -q -f "$D/tests_stub.sql"
for f in "$D"/supabase/migrations/*.sql; do
  psql -d citas -v ON_ERROR_STOP=1 -q -f "$f"
done
