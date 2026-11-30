# VPS EASYPANEL - Livre Backend

**Última atualização:** 2026-11-29

---

## 1. Conexão SSH

| Item | Valor |
|------|-------|
| **IP** | 62.171.185.9 |
| **Alias SSH** | `easypanel` |
| **Usuário** | `root` |
| **Porta** | 22 |
| **Chave privada** | `C:\Users\Anderson\.ssh\contabo_easypanel` |
| **Chave pública** | `C:\Users\Anderson\.ssh\contabo_easypanel.pub` |

**Comando de conexão:**
```bash
ssh easypanel
```

**Configuração em `~/.ssh/config`:**
```
Host easypanel
    HostName 62.171.185.9
    User root
    Port 22
    IdentityFile ~/.ssh/contabo_easypanel
    IdentitiesOnly yes
```

---

## 2. Sistema Operacional

- **Ubuntu 24.04.5 LTS**
- Hostname: `vmi3414413`

---

## 3. Docker

| Componente | Versão |
|------------|--------|
| Docker | 29.9.1 |
| Docker Compose | v5.6.0 |

---

## 4. EasyPanel

- **Instalado e funcionando** (container `easypanel.1.pory08zimes1gmgu6kg60u2ve` rodando há 3 semanas)
- **Porta 3000** exposta (painel web)
- **Traefik** como proxy reverso (portas 80/443)
- **Rede Docker externa:** `easypanel` (nome: `easypanel`)

---

## 5. Livre Backend - Localização

| Tipo | Caminho | Descrição |
|------|---------|-----------|
| **Código fonte (Git)** | `/home/adminvps/livre-backend` | Repositório principal, branch `main` |
| **Deploy EasyPanel** | `/etc/easypanel/projects/livre-backend/livre-backend/code` | Cópia usada pelo EasyPanel para build/deploy |
| **Backups** | `/home/adminvps/livre-backend/backups` | Backups automáticos do PostgreSQL |
| **Scripts** | `/home/adminvps/livre-backend/scripts` | Scripts de backup, deploy, verificação |

---

## 6. Containers do Livre Backend

| Container | Imagem | Porta Interna | Status | Descrição |
|-----------|--------|---------------|--------|-----------|
| `livre-backend_livre-backend-postgres-1` | `postgres:16-alpine` | 5432 | Healthy (3 semanas) | Banco principal |
| `livre-backend_livre-backend-minio-1` | `bitnamilegacy/minio:latest` | 9000-9001 | Up (3 semanas) | Storage S3 |
| `livre-backend_livre-backend-admin-api-1` | Build local | 3002 | Healthy (12 dias) | Admin API + API Pública |
| `livre-backend_livre-backend-auth-service-1` | Build local | 3001 | Healthy (6 dias) | Auth Service |
| `livre-backend_livre-backend-admin-panel-1` | Build local (Next.js) | 3003 | Up (3 dias) | Painel Admin |
| `livre-backend_livre-backend-visual-db-1` | Build local | 3004 | Healthy (12 dias) | Visual DB (placeholder) |
| `livre-backend_livre-backend-postgrest-1` | `postgrest/postgrest:latest` | 3000 | Up (3 semanas) | **PostgREST ativo** (diferente do docker-compose.yml local) |

---

## 7. Arquitetura dos Serviços

```
┌─────────────────────────────────────────────────────────────────┐
│                      TRAEFIK (proxy)                            │
│  livrebackend.gerbox.com.br                                     │
│  /admin/*       → admin-panel:3003                              │
│  /admin/api/*   → admin-api:3002                                │
│  /auth/*        → auth-service:3001                             │
│  /admin/visual-db/* → visual-db:3004                            │
│  /api/rest      → postgrest:3000 (schema public)                │
└─────────────────────────────────────────────────────────────────┘
                              │
          ┌───────────────────┼───────────────────┐
          ▼                   ▼                   ▼
┌─────────────────┐ ┌───────────────┐ ┌─────────────────┐
│  admin-api:3002 │ │ auth-service:3001│ │  postgres:5432  │
│  (Admin + Data) │ │   (Auth JWT)    │ │  (livre_backend)│
└────────┬────────┘ └───────┬─────────┘ └────────┬────────┘
         │                  │                    │
         └──────────────────┴────────────────────┘
                              │
                    ┌─────────┴─────────┐
                    ▼                   ▼
             ┌─────────────┐     ┌─────────────┐
             │   MinIO     │     │  Volumes    │
             │  (storage)  │     │ (postgres,  │
             └─────────────┘     │  minio)     │
                                 └─────────────┘
```

**Rede:** Todos os containers do projeto usam a rede externa `easypanel` com aliases DNS:
- `livre-backend_livre-backend_admin-api`
- `livre-backend_livre-backend_auth-service`
- `livre-backend_livre-backend_admin-panel`
- `livre-backend_livre-backend_visual-db`
- `livre-backend_livre-backend_postgrest`

---

## 8. Variáveis de Ambiente (não exibir valores)

Arquivos `.env` localizados em:
- `/etc/easypanel/projects/livre-backend/livre-backend/code/.env` (usado pelo EasyPanel)
- `/home/adminvps/livre-backend/.env` (desenvolvimento)

**Variáveis principais:**
- `DB_SUPERPASS` - Senha do superuser PostgreSQL
- `JWT_SECRET` - Chave para assinar JWTs
- `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` - Credenciais MinIO
- `MINIO_BUCKET` - Nome do bucket (default: `livre-files`)
- `CORS_ORIGINS` - Origens CORS permitidas
- `PUBLIC_URL` - URL pública (`https://livrebackend.gerbox.com.br`)

---

## 9. Build e Deploy

### Como o EasyPanel faz o build:
1. Usa o `docker-compose.yml` em `/etc/easypanel/projects/livre-backend/livre-backend/code/`
2. **Build context** aponta para `/home/adminvps/livre-backend/services/*` e `/home/adminvps/livre-backend/panel`
3. Aplica `docker-compose.override.yml` para adicionar aliases de rede DNS
4. Reconstrói imagens quando há mudanças no código fonte

### Deploy manual (quando autorizado):

```bash
# 1. Atualizar código no repositório fonte
cd /home/adminvps/livre-backend
git pull origin main

# 2. Sincronizar para pasta do EasyPanel
sudo rsync -avz /home/adminvps/livre-backend/ /etc/easypanel/projects/livre-backend/livre-backend/code/

# 3. Deploy via script (preserva aliases de rede)
cd /etc/easypanel/projects/livre-backend/livre-backend/code
sudo ./scripts/deploy.sh
```

### Script `deploy.sh` faz:
1. `docker compose build` dos serviços alterados
2. `docker compose up -d --force-recreate --no-deps` **com override** (preserva aliases)
3. Aguarda healthcheck (até 150s por serviço)
4. Valida HTTP: `/admin/login`, `/admin/database/records`, `/admin/api/health`, `/auth/me`

---

## 10. Pendências Identificadas

| Item | Status | Observação |
|------|--------|------------|
| **PostgREST ativo na VPS** | ⚠️ Diferente do local | No `docker-compose.yml` da VPS o PostgREST está habilitado; no local foi desabilitado |
| **Git em rebase** | ⚠️ Em andamento | `/home/adminvps/livre-backend` está no meio de `git rebase` (fases 2-4) |
| **Grant perigoso no init.sql** | ✅ Corrigido local | Local: comentado `GRANT SELECT ON livre_auth.users TO anon, authenticated` |
| **PostgREST desabilitado local** | ✅ Feito | Comentado em todos os docker-compose.yml locais |
| **Logs estruturados (Pino)** | ✅ Implementado | admin-api, worker, auth-service |
| **Scripts backup/verify/test-restore** | ✅ Criados | Em `/home/adminvps/livre-backend/scripts/` |
| **Tokens legados sem escopo** | ⏳ Pendente | Migrar `api_tokens` para ter `permissions` |

---

## 11. Procedimentos Futuros

### Build e Deploy (após autorização):
```bash
ssh easypanel
cd /home/adminvps/livre-backend
git pull origin main
sudo rsync -avz /home/adminvps/livre-backend/ /etc/easypanel/projects/livre-backend/livre-backend/code/
cd /etc/easypanel/projects/livre-backend/livre-backend/code
sudo ./scripts/deploy.sh
```

### Verificar status:
```bash
ssh easypanel "sudo ./scripts/deploy.sh --status"
```

### Backup manual:
```bash
ssh easypanel "cd /home/adminvps/livre-backend && ./scripts/backup-host.sh 7"
```

### Verificar backup:
```bash
ssh easypanel "cd /home/adminvps/livre-backend && ./scripts/verify-backup.sh /home/adminvps/livre-backend/backups/.../postgres_livre_backend.dump"
```

### Teste de restauração:
```bash
ssh easypanel "cd /home/adminvps/livre-backend && ./scripts/test-restore.sh /home/adminvps/livre-backend/backups/.../postgres_livre_backend.dump"
```

---

## 12. Segurança

- **Nenhuma senha/token/chave registrada neste documento**
- Chave SSH `contabo_easypanel` usada apenas para autenticação
- Acesso root via SSH apenas com chave (PasswordAuthentication não testado)
- Variáveis sensíveis apenas nos arquivos `.env` na VPS