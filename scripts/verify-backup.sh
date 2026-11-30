#!/bin/bash
# ==============================================================
# LIVRE BACKEND - Verificação de Integridade do Backup
# ==============================================================
# Verifica se o dump do PostgreSQL é válido e legível usando pg_restore --list
# Uso: ./scripts/verify-backup.sh <arquivo_backup.dump>
# ==============================================================

set -euo pipefail

if [ -z "${1:-}" ]; then
    echo "❌ Uso: $0 <arquivo_backup.dump>"
    exit 1
fi

BACKUP_FILE="$1"

if [ ! -f "${BACKUP_FILE}" ]; then
    echo "❌ Arquivo não encontrado: ${BACKUP_FILE}"
    exit 1
fi

if [ ! -f "${BACKUP_FILE}.sha256" ]; then
    echo "❌ Arquivo de checksum não encontrado: ${BACKUP_FILE}.sha256"
    exit 1
fi

echo "🔵 Verificando integridade do backup: ${BACKUP_FILE}"

# 1. Verificar checksum SHA-256
echo "  📋 Verificando checksum SHA-256..."
EXPECTED_CHECKSUM=$(cat "${BACKUP_FILE}.sha256")
ACTUAL_CHECKSUM=$(sha256sum "${BACKUP_FILE}" | awk '{print $1}')

if [ "${EXPECTED_CHECKSUM}" != "${ACTUAL_CHECKSUM}" ]; then
    echo "  ❌ CHECKSUM FALHOU!"
    echo "     Esperado: ${EXPECTED_CHECKSUM}"
    echo "     Atual:    ${ACTUAL_CHECKSUM}"
    exit 1
fi
echo "  ✅ Checksum OK"

# 2. Verificar se pg_restore consegue ler o dump (sem restaurar)
echo "  📋 Verificando estrutura do dump com pg_restore --list..."
PG_CONTAINER=${PG_CONTAINER:-livre-backend_livre-backend-postgres-1}

docker cp "${BACKUP_FILE}" "${PG_CONTAINER}:/tmp/verify_$(basename ${BACKUP_FILE})"
TOC_OUTPUT=$(docker exec "${PG_CONTAINER}" pg_restore -l "/tmp/verify_$(basename ${BACKUP_FILE})" 2>&1)
VERIFY_EXIT_CODE=$?
docker exec "${PG_CONTAINER}" rm -f "/tmp/verify_$(basename ${BACKUP_FILE})"

if [ ${VERIFY_EXIT_CODE} -ne 0 ]; then
    echo "  ❌ pg_restore --list FALHOU!"
    echo "     ${TOC_OUTPUT}"
    exit 1
fi

ENTRY_COUNT=$(echo "${TOC_OUTPUT}" | wc -l)
echo "  ✅ Dump legível - ${ENTRY_COUNT} entradas no TOC"

# 3. Verificar se contém schemas esperados
EXPECTED_SCHEMAS=("livre_auth" "proj_")
MISSING_SCHEMAS=()

for SCHEMA in "${EXPECTED_SCHEMAS[@]}"; do
    if ! echo "${TOC_OUTPUT}" | grep -q "SCHEMA ${SCHEMA}"; then
        MISSING_SCHEMAS+=("${SCHEMA}")
    fi
done

if [ ${#MISSING_SCHEMAS[@]} -gt 0 ]; then
    echo "  ⚠️  AVISO: Schemas esperados não encontrados no dump: ${MISSING_SCHEMAS[*]}"
    echo "     (pode ser normal se não há projetos criados ainda)"
else
    echo "  ✅ Schemas principais presentes"
fi

# 4. Verificar tabelas críticas
CRITICAL_TABLES=("users" "projects" "sessions" "api_tokens" "project_users" "tenants")
MISSING_TABLES=()

for TABLE in "${CRITICAL_TABLES[@]}"; do
    if ! echo "${TOC_OUTPUT}" | grep -q "TABLE.* ${TABLE}"; then
        MISSING_TABLES+=("${TABLE}")
    fi
done

if [ ${#MISSING_TABLES[@]} -gt 0 ]; then
    echo "  ❌ TABELAS CRÍTICAS AUSENTES: ${MISSING_TABLES[*]}"
    exit 1
fi
echo "  ✅ Tabelas críticas presentes"

echo ""
echo "✅ Verificação completa - Backup íntegro e válido!"
exit 0