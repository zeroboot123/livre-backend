#!/bin/bash
# ==============================================================
# LIVRE BACKEND - Teste de Restauração em Banco Temporário
# ==============================================================
# Restaura o backup em um banco de dados temporário (livre_backend_restore_test)
# para validar que a restauração funciona corretamente.
# 
# ATENÇÃO: Requer acesso ao container PostgreSQL como superuser.
# Uso: ./scripts/test-restore.sh <arquivo_backup.dump>
# ==============================================================

set -euo pipefail

if [ -z "${1:-}" ]; then
    echo "❌ Uso: $0 <arquivo_backup.dump>"
    exit 1
fi

BACKUP_FILE="$1"
TEST_DB="livre_backend_restore_test"
PG_CONTAINER=${PG_CONTAINER:-livre-backend_livre-backend-postgres-1}
DB_SUPERUSER=${DB_SUPERUSER:-livre_admin}

if [ ! -f "${BACKUP_FILE}" ]; then
    echo "❌ Arquivo não encontrado: ${BACKUP_FILE}"
    exit 1
fi

if [ ! -f "${BACKUP_FILE}.sha256" ]; then
    echo "❌ Arquivo de checksum não encontrado: ${BACKUP_FILE}.sha256"
    exit 1
fi

echo "🔵 Iniciando teste de restauração: ${BACKUP_FILE}"
echo "   Banco de teste: ${TEST_DB}"

# 1. Verificar checksum primeiro
echo "  📋 Verificando checksum..."
EXPECTED_CHECKSUM=$(cat "${BACKUP_FILE}.sha256")
ACTUAL_CHECKSUM=$(sha256sum "${BACKUP_FILE}" | awk '{print $1}')

if [ "${EXPECTED_CHECKSUM}" != "${ACTUAL_CHECKSUM}" ]; then
    echo "  ❌ CHECKSUM FALHOU!"
    exit 1
fi
echo "  ✅ Checksum OK"

# 2. Copiar dump para o container
DUMP_NAME="test_restore_$(date +%s).dump"
echo "  📋 Copiando dump para container..."
docker cp "${BACKUP_FILE}" "${PG_CONTAINER}:/tmp/${DUMP_NAME}"

# 3. Dropar banco de teste se existir (ignorar erro)
echo "  📋 Removendo banco de teste anterior (se existir)..."
docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d postgres -c "DROP DATABASE IF EXISTS ${TEST_DB};" 2>/dev/null || true

# 4. Criar banco de teste vazio
echo "  📋 Criando banco de teste vazio..."
docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d postgres -c "CREATE DATABASE ${TEST_DB};"

# 5. Restaurar dump no banco de teste
echo "  📋 Restaurando dump (pode levar alguns minutos)..."
RESTORE_OUTPUT=$(docker exec "${PG_CONTAINER}" pg_restore \
    -U "${DB_SUPERUSER}" \
    -d "${TEST_DB}" \
    --clean \
    --if-exists \
    --no-owner \
    --no-privileges \
    "/tmp/${DUMP_NAME}" 2>&1)
RESTORE_EXIT_CODE=$?

# 6. Limpar dump temporário no container
docker exec "${PG_CONTAINER}" rm -f "/tmp/${DUMP_NAME}"

if [ ${RESTORE_EXIT_CODE} -ne 0 ]; then
    echo "  ❌ RESTAURAÇÃO FALHOU!"
    echo "     ${RESTORE_OUTPUT}"
    # Tentar dropar banco de teste
    docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d postgres -c "DROP DATABASE IF EXISTS ${TEST_DB};" 2>/dev/null || true
    exit 1
fi

echo "  ✅ Restauração executada sem erros fatais"

# 7. Validações pós-restauração
echo "  📋 Validando estrutura restaurada..."

# Verificar schemas
SCHEMAS=$(docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d "${TEST_DB}" -tAc "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','pg_catalog','pg_toast') ORDER BY 1;")

if echo "${SCHEMAS}" | grep -q "livre_auth"; then
    echo "    ✅ Schema livre_auth presente"
else
    echo "    ❌ Schema livre_auth AUSENTE"
    exit 1
fi

PROJECT_SCHEMAS=$(echo "${SCHEMAS}" | grep "^proj_" | wc -l)
echo "    ✅ Schemas de projetos: ${PROJECT_SCHEMAS}"

# Verificar tabelas críticas no livre_auth
TABLES=$(docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d "${TEST_DB}" -tAc "SELECT table_name FROM information_schema.tables WHERE table_schema = 'livre_auth' AND table_type = 'BASE TABLE' ORDER BY 1;")

CRITICAL_TABLES=("users" "projects" "sessions" "api_tokens" "project_users" "tenants" "audit_log" "password_resets" "email_settings")
MISSING_TABLES=()

for TABLE in "${CRITICAL_TABLES[@]}"; do
    if ! echo "${TABLES}" | grep -q "^${TABLE}$"; then
        MISSING_TABLES+=("${TABLE}")
    fi
done

if [ ${#MISSING_TABLES[@]} -gt 0 ]; then
    echo "    ❌ Tabelas críticas ausentes em livre_auth: ${MISSING_TABLES[*]}"
    exit 1
fi
echo "    ✅ Todas as tabelas críticas de livre_auth presentes"

# Verificar se há dados nas tabelas principais
USER_COUNT=$(docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d "${TEST_DB}" -tAc "SELECT COUNT(*) FROM livre_auth.users;")
PROJECT_COUNT=$(docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d "${TEST_DB}" -tAc "SELECT COUNT(*) FROM libre_auth.projects;")
echo "    📊 Usuários: ${USER_COUNT} | Projetos: ${PROJECT_COUNT}"

# Verificar projetos - cada um deve ter schema correspondente
if [ "${PROJECT_COUNT}" -gt 0 ]; then
    PROJECT_SCHEMA_MATCH=0
    PROJECT_SCHEMA_MISMATCH=0
    while IFS= read -r line; do
        if [ -n "${line}" ]; then
            PROJECT_SCHEMA=$(echo "${line}" | cut -d'|' -f1 | xargs)
            if echo "${SCHEMAS}" | grep -q "^${PROJECT_SCHEMA}$"; then
                PROJECT_SCHEMA_MATCH=$((PROJECT_SCHEMA_MATCH + 1))
            else
                PROJECT_SCHEMA_MISMATCH=$((PROJECT_SCHEMA_MISMATCH + 1))
                echo "    ⚠️  Projeto sem schema correspondente: ${PROJECT_SCHEMA}"
            fi
        fi
    done <<< "$(docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d "${TEST_DB}" -tAc "SELECT schema_name FROM libre_auth.projects WHERE schema_name IS NOT NULL;")"
    
    echo "    ✅ Projetos com schema válido: ${PROJECT_SCHEMA_MATCH}"
    if [ "${PROJECT_SCHEMA_MISMATCH}" -gt 0 ]; then
        echo "    ⚠️  Projetos sem schema: ${PROJECT_SCHEMA_MISMATCH}"
    fi
fi

# 8. Limpar banco de teste
echo "  📋 Limpando banco de teste..."
docker exec "${PG_CONTAINER}" psql -U "${DB_SUPERUSER}" -d postgres -c "DROP DATABASE IF EXISTS ${TEST_DB};" 2>/dev/null || true

echo ""
echo "✅ TESTE DE RESTAURAÇÃO CONCLUÍDO COM SUCESSO!"
echo "   O backup ${BACKUP_FILE} é válido e restaurável."
exit 0