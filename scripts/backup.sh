#!/bin/bash
# ==============================================================
# LIVRE BACKEND - Script de Backup Automático
# ==============================================================
# Uso: ./scripts/backup.sh [retention_days] [--verify]
# Exemplo: ./scripts/backup.sh 7 --verify
#
# Opções:
#   --verify    Executa verificação de integridade após o backup (pg_restore --list)
# ==============================================================

set -euo pipefail

RETENTION=${1:-7}
VERIFY=false

# Parse argumentos
for arg in "$@"; do
    case $arg in
        --verify)
            VERIFY=true
            ;;
        *)
            if [[ $arg =~ ^[0-9]+$ ]]; then
                RETENTION=$arg
            fi
            ;;
    esac
done

BACKUP_DIR="./backups"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
FILENAME="livre_backend_${TIMESTAMP}.dump"
CHECKSUM_FILE="${FILENAME}.sha256"

echo "🔵 Iniciando backup: ${FILENAME}"

# pg_dump no formato custom (-Fc) permite restore/teste com pg_restore.
docker compose exec -T postgres pg_dump \
    -U ${DB_SUPERUSER:-livre_admin} \
    -Fc \
    libre_backend > "${BACKUP_DIR}/${FILENAME}"

# Verificação de integridade: checksum SHA-256.
sha256sum "${BACKUP_DIR}/${FILENAME}" | awk '{print $1}' > "${BACKUP_DIR}/${CHECKSUM_FILE}"
echo "✅ Backup criado: ${FILENAME} ($(du -h "${BACKUP_DIR}/${FILENAME}" | cut -f1))"

# Verificação opcional com pg_restore --list
if [ "$VERIFY" = true ]; then
    echo "🔵 Executando verificação de integridade..."
    if ./scripts/verify-backup.sh "${BACKUP_DIR}/${FILENAME}"; then
        echo "✅ Verificação de integridade passou"
    else
        echo "❌ Verificação de integridade FALHOU!"
        exit 1
    fi
fi

# Remover backups antigos (além da retentção).
find "${BACKUP_DIR}" -name "livre_backend_*.dump*" -mtime +${RETENTION} -delete
echo "🧹 Backups com mais de ${RETENTION} dias removidos"

echo "✅ Backup concluído com sucesso!"
