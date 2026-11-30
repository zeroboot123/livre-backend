# LIVRE BACKEND — DIAGNÓSTICO TÉCNICO COMPLETO DA ARQUITETURA ATUAL

**Data:** 2026-11-26  
**Versão analisada:** 0.4.0 (commit recente)  
**Escopo:** Análise somente leitura — código, configurações, schemas e documentação  

---

## 1. RESUMO EXECUTIVO

O **Livre Backend** é uma plataforma **BaaS (Backend-as-a-Service) multi-projeto** funcional, com isolamento por schema PostgreSQL, autenticação JWT, API pública de dados autenticada por token, painel administrativo (Next.js), storage S3 (MinIO), filas de tarefas, versionamento de schema via migrações SQL idempotentes e RLS (Row Level Security) aplicada em tempo de execução.

**Pontos fortes já implementados:**
- Isolamento físico por projeto via schemas dedicados (`proj_*`)
- Autenticação robusta com Access Token (15min) + Refresh Token rotativo (7 dias)
- API pública com filtros avançados, paginação por cursor, ordenação, `select`, transações em lote, RPC allowlist
- RLS dinâmica baseada em regras configuráveis por tabela/projeto, com contexto de usuário/tenant
- Idempotência via header `Idempotency-Key`
- Worker de tarefas assíncronas com `FOR UPDATE SKIP LOCKED` (sem Redis)
- Migrações SQL seguras com validação de comandos proibidos
- Auditoria de operações críticas

**Lacunas para se tornar plataforma SaaS multiempresa:**
- **Não existe isolamento multiempresa (tenant) dentro de um mesmo projeto** — o conceito de `tenants` existe no schema `livre_auth` mas **não é usado** pela API pública nem pelo RLS
- RLS atual usa `app.current_user_id` e `app.current_tenant_id` mas o `tenant_id` vem do token da API, não de uma vinculação `company_members`
- Um mesmo usuário pode pertencer a múltiplos projetos (`project_users`), mas **não há estrutura de "empresa" (company) com dados operacionais isolados**
- API Keys são por projeto, não por empresa
- Não há provisionamento automático de empresa/tenant com schema próprio ou RLS por empresa

---

## 2. ARQUITETURA GERAL

### 2.1 Tecnologias Utilizadas

| Camada | Tecnologia |
|--------|------------|
| Banco de Dados | PostgreSQL 16 (Alpine) |
| API REST Automática | PostgREST v12 (inutilizada — schema `public` vazio) |
| Auth Service | Fastify + TypeScript (porta 3001) |
| Admin API | Fastify + TypeScript (porta 3002) — **API administrativa + API pública de dados** |
| Visual DB | Fastify + TypeScript (porta 3004) — placeholder |
| Worker | Node.js + postgres.js (porta —) — filas com `FOR UPDATE SKIP LOCKED` |
| Admin Panel | Next.js 14 (App Router) + TypeScript (porta 3003) |
| Storage | MinIO (S3-compatible) |
| Proxy/Deploy | Traefik / EasyPanel / Coolify |
| Orquestração | Docker Compose (rede interna `livre_backend_net`) |
| Criptografia | Argon2id (auth-service), scrypt (admin-api), AES-256-GCM (secrets) |
| JWT | `jose` (HS256, issuer `livre-backend`) |

### 2.2 Estrutura de Diretórios

```
livre_backend/
├── docker-compose.yml              # Orquestração completa
├── docker/
│   ├── postgres/
│   │   ├── init.sql                # Schema global + roles + funções RLS
│   │   ├── pg_hba.conf
│   │   └── entrypoint-custom.sh
│   └── traefik/
├── services/
│   ├── auth/                       # Auth Service (login, refresh, reset, admin users)
│   │   ├── src/
│   │   │   ├── config/index.ts
│   │   │   ├── db/pool.ts
│   │   │   ├── middleware/auth.ts
│   │   │   ├── routes/auth.ts, admin.ts, health.ts
│   │   │   ├── services/auth.service.ts, user.service.ts
│   │   │   └── utils/crypto.ts, password.ts, helpers.ts, secret-box.ts
│   │   └── Dockerfile
│   ├── admin-api/                  # Admin API + API Pública de Dados
│   │   ├── src/
│   │   │   ├── index.ts            # 3000+ linhas — rotas admin + /public/*
│   │   │   ├── db/pool.ts, project-schema.ts, migrate.ts
│   │   │   ├── services/
│   │   │   │   ├── public-query.ts  # Parser seguro de query string
│   │   │   │   ├── rpc.ts           # RPC allowlist + transações
│   │   │   │   ├── scopes.ts        # Escopos de token (read/write/rpc/auth)
│   │   │   │   ├── idempotency.ts   # Idempotency-Key
│   │   │   │   ├── sql-migrations.ts
│   │   │   │   ├── email.ts, storage.ts, audit.ts
│   │   │   └── utils/crypto.ts, password.ts, secret-box.ts
│   │   ├── test/*.test.ts          # 51 testes (Vitest)
│   │   └── Dockerfile
│   ├── worker/                     # Worker de filas
│   │   ├── src/index.ts
│   │   └── Dockerfile
│   ├── visual-db/                  # Editor visual (placeholder)
│   └── panel/                      # Admin Panel (Next.js)
│       ├── src/
│       │   ├── app/                # Rotas Next.js (dashboard, projects, database, etc.)
│       │   ├── components/         # UI components
│       │   └── lib/                # api-client, auth-context, data-api, projects, public-env
│       └── Dockerfile
├── docs/
│   ├── api/                        # Documentação de endpoints
│   └── audit/                      # Auditorias fase 1–7
├── backups/                        # Volume para backups
├── VERSION, CHANGELOG.md, AGENTS.md
```

### 2.3 Serviços e Comunicação

```
┌─────────────────────────────────────────────────────────────────────┐
│                        TRAEFIK / PROXY                              │
│  /auth/* → auth-service:3001                                        │
│  /admin/* → admin-panel:3003                                        │
│  /admin/api/* → admin-api:3002                                      │
│  /admin/visual-db/* → visual-db:3004                                │
│  /api/rest → postgrest:3000 (schema public — vazio)                 │
└─────────────────────────────────────────────────────────────────────┘
                              │
          ┌───────────────────┼───────────────────┐
          ▼                   ▼                   ▼
┌─────────────────┐ ┌───────────────┐ ┌─────────────────┐
│  auth-service   │ │  admin-api    │ │     worker      │
│   (porta 3001)  │ │   (porta 3002)│ │   (background)  │
└────────┬────────┘ └───────┬───────┘ └────────┬────────┘
         │                  │                   │
         └──────────────────┼───────────────────┘
                            ▼
                 ┌─────────────────────┐
                 │   PostgreSQL 16     │
                 │   (porta 5432)      │
                 │  Schemas:           │
                 │  - livre_auth       │
                 │  - proj_* (projetos)│
                 └─────────────────────┘
                            │
                            ▼
                 ┌─────────────────────┐
                 │      MinIO          │
                 │   (Storage S3)      │
                 └─────────────────────┘
```

- **auth-service** e **admin-api** conectam ao PostgreSQL com usuários distintos (`PG_AUTHUSER`, `PG_ADMINUSER`) — ambos **superuser** (`livre_admin`)
- **worker** conecta como `DB_SUPERUSER` (superuser)
- **PostgREST** conecta como `PG_AUTHUSER` mas expõe apenas schema `public` (vazio)
- Comunicação entre serviços: **via banco de dados** (tabelas compartilhadas em `livre_auth`) + HTTP interno para validações (ex.: `admin-api` chama `auth-service` via `/auth/me` no painel)

### 2.4 Middlewares Principais

| Serviço | Middleware | Função |
|---------|------------|--------|
| auth-service | `authMiddleware` | Valida JWT Bearer, popula `request.user` (JWTPayload) |
| auth-service | `adminMiddleware` | Exige `role === 'admin'` |
| admin-api | Hook global `preHandler` | Valida JWT Bearer (painel admin) — exceto `/health` e `/public/*` |
| admin-api | `requireApiToken` | Valida `X-API-Key` ou `Bearer` (hash SHA-256), verifica escopo |
| admin-api | `requireProject` | Exige header `X-Project-Id` para rotas administrativas de dados |
| admin-api | `withRlsContext` | `SET LOCAL ROLE authenticated` + `set_config('app.current_user_id/tenant_id')` |
| admin-api | `withIdempotency` | Verifica/replay `Idempotency-Key` em operações de escrita |

---

## 3. BANCO DE DADOS E SCHEMAS

### 3.1 Schema Global: `livre_auth`

**Finalidade:** Metadados da plataforma, usuários globais, projetos, tokens, configurações, auditoria.

| Tabela | Finalidade | Registros (estimado) | PK | FKs | Índices | Campos empresa |
|--------|------------|----------------------|-----|-----|---------|----------------|
| `users` | Usuários globais da plataforma (admins do painel) | ~10 | `id` (UUID) | — | email unique | — |
| `sessions` | Refresh tokens (hash) | ~50 | `id` (UUID) | `user_id → users` | user_id, refresh_token_hash | — |
| `projects` | Projetos (apps) — cada um tem schema dedicado | ~5 | `id` (UUID) | — | slug unique, schema_name unique | — |
| `tenants` | **Empresas/tenants por projeto** (existente mas **não usado**) | 0 | `id` (UUID) | `project_id → projects` | (project_id,slug), (project_id,schema_name) | `project_id` |
| `project_users` | Vinculação usuário ↔ projeto (+ tenant opcional) | ~20 | `id` (UUID) | `user_id→users`, `project_id→projects`, `tenant_id→tenants` | (user_id,project_id) unique | `tenant_id` (opcional) |
| `audit_log` | Logs de auditoria | ~100 | `id` (UUID) | `user_id→users`, `project_id→projects`, `tenant_id→tenants` | user_id, created_at | `project_id`, `tenant_id` |
| `password_resets` | Tokens de recuperação de senha | ~5 | `id` (UUID) | `user_id→users` | — | — |
| `email_settings` | SMTP global (singleton id=1) | 1 | `id` (int) | — | — | — |
| `project_email_settings` | SMTP por projeto | ~3 | `id` (UUID) | `project_id→projects` | project_id unique | `project_id` |
| `files` | Metadados de arquivos (MinIO) | ~50 | `id` (UUID) | `uploaded_by→users` | created_at, attached_table+id, project_id | `project_id` |
| `option_sets` | Option sets por projeto | ~10 | `id` (UUID) | `project_id→projects` | (project_id,name) unique | `project_id` |
| `option_set_options` | Opções dos option sets | ~50 | `id` (UUID) | `option_set_id→option_sets` | option_set_id+sort_order | — |
| `sql_migrations` | Histórico de migrações SQL por projeto | ~20 | `id` (UUID) | `project_id→projects` | project_id+created_at, (project_id,filename) unique where success | `project_id` |
| `api_settings` | Config global da API pública (singleton) | 1 | `id` (int) | — | — | — |
| `project_api_settings` | Config da API por projeto | ~5 | `project_id` (UUID) | `project_id→projects` | — | `project_id` |
| `project_api_exposed_tables` | Tabelas expostas na API pública por projeto | ~30 | (project_id,table_name) | `project_id→projects` | project_id | `project_id` |
| `api_tokens` | API Keys (hash SHA-256) por projeto | ~10 | `id` (UUID) | `project_id→projects` | token_hash, project_id | `project_id`, `context_user_id`, `context_tenant_id` |
| `rls_rules` | Regras RLS por tabela/projeto | 0 | `id` (UUID) | `project_id→projects` | project_id+table_name | `project_id` |
| `project_rpc_allowed` | Allowlist de funções RPC por projeto | ~5 | (project_id,function_name) | `project_id→projects` | project_id | `project_id` |
| `idempotency_keys` | Chaves de idempotência por projeto | ~20 | `id` (UUID) | `project_id→projects` | project_id, (project_id,key) unique | `project_id` |
| `tasks` | Fila de tarefas assíncronas | ~10 | `id` (UUID) | `project_id→projects` | status+run_at (where pending), project_id+status | `project_id`, `context_user_id`, `context_tenant_id` |

### 3.2 Schemas de Projeto: `proj_<slug>`

Cada projeto criado gera um schema dedicado (ex.: `proj_gbfatura`, `proj_zeroboot`).

**Estrutura padrão (criada por `ensureProjectSchema`):**

| Tabela | Finalidade | Campos embutidos (built-in) |
|--------|------------|------------------------------|
| `users` | Usuários nativos do app (clientes finais) | `id`, `email`, `password_hash` (scrypt), `slug`, `email_confirmed`, `token_version`, `created_at`, `updated_at` |
| `<custom>` | Data types criados pelo painel | `id`, `created_at`, `updated_at`, `creator` (FK→users), `slug` |

**Características:**
- Isolamento **físico**: cada projeto = schema PostgreSQL separado
- Tabelas de um projeto **não enxergam** tabelas de outro
- RLS aplicada **dentro** do schema do projeto via policies geradas dinamicamente
- Permissões: `GRANT USAGE ON SCHEMA ... TO authenticated` + `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES ... TO authenticated`

### 3.3 Classificação das Tabelas

| Categoria | Tabelas |
|-----------|---------|
| **Globais da plataforma** | `users`, `sessions`, `projects`, `project_users`, `audit_log`, `password_resets`, `email_settings`, `api_settings`, `api_tokens` (legado global), `option_sets` (legado global), `files` (legado global) |
| **Relacionadas a usuários** | `users`, `sessions`, `password_resets`, `project_users` |
| **Relacionadas a empresas (tenants)** | `tenants`, `project_users.tenant_id` |
| **Relacionadas a dados operacionais (por projeto)** | Todas as tabelas nos schemas `proj_*` + `files`, `option_sets`, `sql_migrations`, `project_api_exposed_tables`, `project_rpc_allowed`, `idempotency_keys`, `tasks`, `rls_rules`, `project_email_settings`, `project_api_settings` |
| **Relacionadas à autenticação** | `users`, `sessions`, `password_resets`, `api_tokens` (auth via API Key), `project_users` (vinculação projeto) |

### 3.4 Relacionamentos Principais

```
livre_auth.users (1) ─────< (N) livre_auth.sessions
livre_auth.users (1) ─────< (N) livre_auth.password_resets
livre_auth.users (1) ─────< (N) livre_auth.project_users (N) >───── (1) livre_auth.projects
livre_auth.projects (1) ─────< (N) livre_auth.tenants
livre_auth.tenants (1) ─────< (N) livre_auth.project_users (tenant_id opcional)
livre_auth.projects (1) ─────< (N) livre_auth.project_api_settings
livre_auth.projects (1) ─────< (N) livre_auth.project_api_exposed_tables
livre_auth.projects (1) ─────< (N) livre_auth.project_rpc_allowed
livre_auth.projects (1) ─────< (N) livre_auth.project_email_settings
livre_auth.projects (1) ─────< (N) livre_auth.rls_rules
livre_auth.projects (1) ─────< (N) livre_auth.sql_migrations
livre_auth.projects (1) ─────< (N) livre_auth.idempotency_keys
livre_auth.projects (1) ─────< (N) livre_auth.tasks
livre_auth.projects (1) ─────< (N) livre_auth.files (project_id)
livre_auth.projects (1) ─────< (N) livre_auth.option_sets (project_id)
livre_auth.api_tokens (N) >───── (1) livre_auth.projects (project_id)
```

---

## 4. AUTENTICAÇÃO E SESSÕES

### 4.1 Auth Service (`services/auth`)

| Funcionalidade | Implementação |
|----------------|---------------|
| **Registro inicial** | `POST /auth/register` — só funciona se `needsSetup=true` (zero usuários). Cria primeiro admin com `role='admin'` |
| **Login** | `POST /auth/login` — valida email+senha (Argon2id), emite Access Token (JWT 15min) + Refresh Token (opaco, 7 dias) |
| **Refresh** | `POST /auth/refresh` — rotação atômica com `SELECT ... FOR UPDATE`; revoga token antigo, emite novo par |
| **Logout** | `POST /auth/logout` — revoga refresh token específico (`revoked=TRUE`) |
| **Me** | `GET /auth/me` — valida Access Token, retorna usuário |
| **Troca de senha (logado)** | `POST /auth/change-password` — exige senha atual, revoga **todas** sessões do usuário |
| **Recuperação de senha** | `POST /auth/forgot-password` → token 1h em `password_resets` → email com link `/admin/reset-password?token=` → `POST /auth/reset-password` valida token, atualiza senha, revoga sessões |
| **Admin: criar usuário** | `POST /auth/users` (com `authMiddleware`) — painel cria usuários do sistema |
| **Admin: bloquear/desbloquear** | `PATCH /auth/admin/users/:id/block|unblock` — revoga sessões ao desbloquear |
| **Admin: listar sessões** | `GET /auth/admin/sessions` — sessões ativas (não revogadas, não expiradas) |
| **Admin: revogar sessão** | `DELETE /auth/admin/sessions/:id` |

### 4.2 Tokens

| Token | Tipo | Validade | Armazenamento | Rotação |
|-------|------|----------|---------------|---------|
| **Access Token** | JWT (HS256) | 15 min (config `JWT_EXPIRATION`) | Cliente (memory/localStorage) | Não — emite novo no refresh |
| **Refresh Token** | Opaco (32 bytes hex) | 7 dias (config `JWT_REFRESH_EXPIRATION`) | Banco: `livre_auth.sessions.refresh_token_hash` (SHA-256) | **Sim** — a cada uso, antigo revogado, novo emitido |
| **Reset Token** | Opaco | 1 hora | Banco: `livre_auth.password_resets.token` | Single-use (`used=TRUE`) |

### 4.3 Payload JWT (Access Token)

```typescript
interface JWTPayload {
  sub: string;        // user_id (UUID)
  email: string;
  project_id?: string; // não usado no auth-service atual
  tenant_id?: string;  // não usado no auth-service atual
  role: string;       // 'admin' | 'user'
}
```

### 4.4 Identificação do Usuário em Cada Requisição

1. **Painel Admin (`/admin/*`)**:
   - Header `Authorization: Bearer <access_token>`
   - Middleware global no `admin-api` valida JWT → `request.user = JWTPayload`
   - `X-Project-Id` header define projeto ativo para operações de dados

2. **API Pública (`/public/*`)**:
   - Header `X-API-Key: lv_...` **OU** `Authorization: Bearer lv_...`
   - `requireApiToken` busca `api_tokens` por `token_hash` (SHA-256)
   - Retorna `tokenRow` com: `project_id`, `schema_name`, `context_user_id`, `context_tenant_id`, `permissions`
   - `withRlsContext` executa: `SET LOCAL ROLE authenticated` + `set_config('app.current_user_id', ...)` + `set_config('app.current_tenant_id', ...)`

3. **Auth Service (`/auth/*`)**:
   - Header `Authorization: Bearer <access_token>`
   - `authMiddleware` valida JWT → `request.user = JWTPayload`

### 4.5 Controle de Sessões Simultâneas

- **Não há limite configurável** de sessões por usuário
- Cada login cria nova entrada em `sessions`
- Logout revoga apenas o refresh token usado
- Troca de senha / reset / bloqueio revogam **todas** sessões do usuário
- Expiração automática via `expires_at` + `revoked` flag

---

## 5. USUÁRIOS, EMPRESAS E VÍNCULOS

### 5.1 Estruturas Existentes

| Entidade | Tabela | Observações |
|----------|--------|-------------|
| **Usuário global (admin painel)** | `livre_auth.users` | `role: 'admin'|'user'`, `active`, `blocked`, `email_confirmed` |
| **Usuário nativo do app (cliente final)** | `proj_*.users` | Senha scrypt, `token_version` para invalidação em logout, `email_confirmed` |
| **Projeto (App)** | `livre_auth.projects` | `schema_name` (ex.: `proj_gbfatura`), `public_key`, `active` |
| **Empresa/Tenant** | `livre_auth.tenants` | **Existe no schema mas NÃO É USADA** pela API pública nem RLS. Campos: `project_id`, `name`, `slug`, `schema_name`, `config`, `active` |
| **Vinculação Usuário↔Projeto** | `livre_auth.project_users` | `user_id`, `project_id`, `tenant_id` (opcional), `role`, `permissions` (JSONB), `active` |
| **Vinculação Usuário↔Empresa** | `project_users.tenant_id` | Opcional — um usuário de projeto pode pertencer a um tenant |
| **Perfis/Papéis** | `project_users.role` | String livre (ex.: `'admin'`, `'manager'`, `'user'`) — **não há tabela de roles/permissões normalizada** |
| **Permissões** | `project_users.permissions` (JSONB) | Objeto livre — **não há sistema de permissões granular (RBAC/ABAC)** |
| **Convites** | **NÃO EXISTE** | — |
| **Aprovação de empresas** | **NÃO EXISTE** | `tenants.active` existe mas sem fluxo de aprovação |
| **Bloqueio de empresas** | **NÃO EXISTE** | `tenants.active` booleano apenas |

### 5.2 Um usuário pode pertencer a várias empresas?

**Sim, tecnicamente possível** via `project_users`:
- Um `user_id` pode ter múltiplas linhas em `project_users` com diferentes `project_id`
- Dentro de um mesmo projeto, `UNIQUE(user_id, project_id)` impede duplicidade
- `tenant_id` é opcional — um usuário de projeto **pode ou não** estar vinculado a um tenant

**Porém na prática:**
- A API pública (`/public/*`) **não usa `tenant_id`** da vinculação `project_users`
- O `context_tenant_id` vem do **token da API** (`api_tokens.context_tenant_id`), não da vinculação do usuário
- Não há endpoint para listar/gerenciar tenants no painel
- Não há RLS baseada em `company_members` ou similar

### 5.3 Onde estão papéis e permissões?

| Nível | Onde | Formato |
|-------|------|---------|
| **Global (painel)** | `livre_auth.users.role` | `'admin' | 'user'` — usado no `adminMiddleware` |
| **Projeto (painel)** | `livre_auth.project_users.role` | String livre — usado no painel para UI, **não enforceado no backend** |
| **Projeto (dados)** | `project_users.permissions` (JSONB) | Objeto livre — **não validado nem enforceado** |
| **API Pública** | `api_tokens.permissions` (JSONB) | Escopos: `read`, `write`, `rpc`, `auth` (Fase 7) — verificado em `hasTokenScope` |

---

## 6. ROW LEVEL SECURITY (RLS) — DIAGNÓSTICO COMPLETO

### 6.1 Como funciona hoje

1. **Regras definidas no painel** → salvas em `livre_auth.rls_rules` (`project_id`, `table_name`, `field`, `operator`, `value`)
2. **Aplicação dinâmica** (`applyRlsPolicies`):
   - Remove policies antigas da tabela
   - Se **sem regras**: `ALTER TABLE ... DISABLE ROW LEVEL SECURITY` + grants
   - Se **com regras**: gera condição SQL (`rlsCondition`), cria policy `livre_rls` com `FOR ALL TO authenticated USING (cond) WITH CHECK (cond)`, `ENABLE ROW LEVEL SECURITY`
3. **Execução de consulta** (`withRlsContext`):
   - `SET LOCAL ROLE authenticated` (role sem superuser, sem BYPASSRLS)
   - `set_config('app.current_user_id', tokenRow.context_user_id, true)`
   - `set_config('app.current_tenant_id', tokenRow.context_tenant_id, true)`
   - Executa query dentro da transação

### 6.2 Operadores Suportados nas Regras RLS

| Operador | Valor Especial | SQL Gerado |
|----------|----------------|------------|
| `=` | `{{current_user}}` | `campo::text = current_setting('app.current_user_id')` |
| `!=` | `{{current_user}}` | `campo::text <> current_setting('app.current_user_id')` |
| `=` | `{{current_tenant}}` | `campo::text = current_setting('app.current_tenant_id')` |
| `!=` | `{{current_tenant}}` | `campo::text <> current_setting('app.current_tenant_id')` |
| `=`, `!=`, `>`, `<`, `>=`, `<=` | valor literal | `campo::text = 'valor'` (cast para text) |
| `contains` | valor literal | `campo::text ILIKE '%valor%'` |
| `is_null` | — | `campo IS NULL` |
| `is_not_null` | — | `campo IS NOT NULL` |

### 6.3 Estado Atual das Tabelas

| Schema/Tabela | RLS Habilitado? | Forçado? | Políticas | Observação |
|---------------|-----------------|----------|-----------|------------|
| `livre_auth.*` | **Não** (exceto grants) | Não | — | Acessadas apenas por superuser (admin-api, auth-service, worker) |
| `proj_*.users` | **Sob demanda** | Não | 1 policy `livre_rls` se houver regras | Nativa do projeto |
| `proj_*.<custom>` | **Sob demanda** | Não | 1 policy `livre_rls` se houver regras | Criadas via painel/migrações |
| Tabelas sem regras RLS | **Desabilitado** | Não | — | `DISABLE ROW LEVEL SECURITY` — acesso total para `authenticated` |

### 6.4 Análise Crítica

| Aspecto | Situação | Problema |
|---------|----------|----------|
| **RLS habilitado ≠ isolamento funcional** | ⚠️ Parcial | Se não há regras cadastradas, RLS fica **desabilitado** — tabela totalmente aberta para `authenticated` |
| **Contexto de empresa** | ❌ Não funcional | `app.current_tenant_id` vem do **token da API**, não de vinculação usuário↔empresa. Não há `company_members` |
| **Bypass possível** | ⚠️ Sim | Superuser (`livre_admin`) ignora RLS. Admin-api, auth-service, worker conectam como superuser |
| **Políticas usam JWT** | ❌ Não | Usam `set_config` via `withRlsContext` — o JWT do painel admin **não** define contexto RLS na API pública |
| **Validação via company_members** | ❌ Não existe | Não há tabela `company_members` nem verificação de pertencimento |

### 6.5 Tabelas com Dados Empresariais sem Proteção RLS

Todas as tabelas customizadas nos schemas `proj_*` que **não têm regras RLS cadastradas** ficam com RLS desabilitado — qualquer token com escopo `read` acessa todos os registros.

---

## 7. API KEYS E SEGURANÇA

### 7.1 Criação e Armazenamento

- **Endpoint:** `POST /admin/api/api-tokens` (painel admin)
- **Geração:** Prefixo `lv_` + 32 bytes aleatórios (hex) = `lv_<64_chars>`
- **Armazenamento:** `livre_auth.api_tokens`
  - `token_prefix` (ex.: `lv_abc123`) — para identificação no painel
  - `token_hash` — SHA-256 do token completo
  - `project_id` — **cada token pertence a UM projeto**
  - `context_user_id`, `context_tenant_id` — opcionais, definem contexto RLS
  - `permissions` (JSONB) — escopos: `read`, `write`, `rpc`, `auth` (Fase 7)
  - `revoked`, `last_used_at`

### 7.2 Validação

```sql
-- Em authenticateApiToken:
SELECT t.id, t.project_id, t.context_user_id, t.context_tenant_id, p.schema_name
FROM livre_auth.api_tokens t
JOIN livre_auth.projects p ON p.id = t.project_id
WHERE t.token_hash = sha256(token_recebido) AND t.revoked = FALSE
  AND t.project_id IS NOT NULL AND p.schema_name IS NOT NULL
```

### 7.3 Escopos (Fase 7)

| Rota | Escopo Exigido |
|------|----------------|
| `GET /public/:table`, `GET /public/:table/:id`, `GET /public/_meta` | `read` |
| `POST /public/:table`, `PATCH /public/:table/:id`, `DELETE /public/:table/:id` | `write` |
| `POST /public/rpc/:name`, `POST /public/transaction`, `POST /public/wf/:name` | `rpc` |

- Tokens **legados (sem `permissions`)** → acesso total (compatibilidade)
- Tokens **com `permissions`** → apenas escopos declarados

### 7.4 Separação Público/Privado

- **Não há distinção** entre chaves públicas e privadas — todas são `api_tokens` com mesmo formato
- `context_user_id`/`context_tenant_id` permitem simular "usuário logado" para RLS
- Service role / credenciais privilegiadas: **não existem** — admin-api usa superuser apenas internamente

### 7.5 Possibilidade de Ignorar RLS

| Cenário | RLS Aplicado? |
|---------|---------------|
| Token de API válido + `withRlsContext` | **Sim** — `SET LOCAL ROLE authenticated` |
| Superuser (`livre_admin`) direto no PSQL | **Não** — BYPASSRLS |
| Admin-api / auth-service / worker (conectam como superuser) | **Não** — operações administrativas ignoram RLS |
| PostgREST (role `anon`/`authenticated` no schema `public`) | N/A — schema vazio |

### 7.6 Roteamento de Autenticação

| Rota | Autenticação |
|------|--------------|
| `/auth/*` | JWT (Access Token) — auth-service |
| `/admin/*` (painel) | JWT (Access Token) — admin-api hook global |
| `/admin/api/*` (admin endpoints) | JWT (Access Token) — admin-api hook global |
| `/public/*` (Data API) | **API Key** (`X-API-Key` ou `Bearer`) — `requireApiToken` |
| `/health` | Nenhuma |
| `/api/rest` (PostgREST) | JWT (role `anon`/`authenticated`) — **inutilizado** |

### 7.7 Acesso Cruzado Entre Empresas/Projetos

- **Um token de API pertence a UM projeto** (`project_id` na tabela `api_tokens`)
- O token **não consegue acessar dados de outro projeto** — `schema_name` vem do projeto do token
- **Não existe isolamento por empresa dentro do projeto** — todos os tokens do projeto veem as mesmas tabelas (salvo RLS por `context_tenant_id` configurado no token)

---

## 8. API DE DADOS (PÚBLICA) — `/public/*`

### 8.1 Operações Suportadas

| Método | Rota | Descrição |
|--------|------|-----------|
| `GET` | `/public/:table` | Listar com filtros, ordenação, paginação, cursor, `select` |
| `GET` | `/public/:table/:id` | Buscar por ID |
| `POST` | `/public/:table` | Inserir (com idempotência, slug auto, creator auto) |
| `PATCH` | `/public/:table/:id` | Atualizar (campos imutáveis: id, created_at, creator) |
| `DELETE` | `/public/:table/:id` | Excluir (com idempotência) |
| `POST` | `/public/rpc/:name` | Executar função RPC allowlist (1 arg jsonb) |
| `POST` | `/public/transaction` | Lote atômico (insert/update/delete/rpc) com timeouts |
| `POST` | `/public/wf/:name` | Workflow API (placeholder — ecoa payload) |
| `GET` | `/public/_meta` | Metadados: tabelas expostas, config API |
| `GET/POST` | `/public/auth/:project/*` | Auth nativo do projeto (signup, login, me, logout) |

### 8.2 Filtros e Query Parameters

Compatível com sintaxe PostgREST-like:

| Parâmetro | Exemplo | Descrição |
|-----------|---------|-----------|
| `coluna=eq.valor` | `status=eq.ATIVO` | Igualdade |
| `coluna=neq.valor` | `status=neq.CANCELADO` | Diferença |
| `coluna=gt.valor` | `valor=gt.100` | Maior que |
| `coluna=gte.valor` | `valor=gte.100` | Maior ou igual |
| `coluna=lt.valor` | `data=lt.2026-12-31` | Menor que |
| `coluna=lte.valor` | `valor=lte.500` | Menor ou igual |
| `coluna=like.*val*` | `nome=like.*silva*` | LIKE (curinga `*`) |
| `coluna=ilike.*val*` | `nome=ilike.*silva*` | ILIKE (case-insensitive) |
| `coluna=in.(a,b,c)` | `status=in.(A,B)` | IN lista |
| `coluna=is.null` | `pago_em=is.null` | IS NULL |
| `coluna=not.eq.valor` | `status=not.eq.CANCELADO` | NOT (operador) |
| `or=(...)` | `or=(status.eq.A,valor.gt.1000)` | OR combinado |
| `search=termo` | `search=silva` | Busca textual em todas colunas visíveis |
| `select=col1,col2` | `select=id,nome,valor` | Projeção de colunas |
| `order=col.asc,col2.desc` | `order=created_at.desc,id.desc` | Ordenação |
| `limit=N` | `limit=100` | Limite (padrão 50, máx 1000) |
| `offset=N` | `offset=200` | Offset (paginação tradicional) |
| `cursor=...` | `cursor=W3si...` | Paginação keyset (opaco, base64url) |
| `Prefer: count=none` | Header | Desabilita `count(*)` |

### 8.3 Segurança e Validação

- **Valores sempre parametrizados** (`$1..$n`) — nunca concatenados
- **Identificadores validados** contra catálogo (`qident` + verificação de existência)
- **Tipos validados** conforme `data_type` real da coluna (UUID, int, numeric, boolean, date, timestamp, jsonb, text)
- **Colunas ocultas** (`password_hash`, `token_version`, `refresh_token*`, `email_token`, `email_confirmed`) **nunca** selecionáveis nem filtráveis
- **Tabela deve estar exposta** em `project_api_exposed_tables`
- **Data API deve estar habilitada** em `project_api_settings.data_api_enabled`
- **RLS aplicada** via `withRlsContext` (role `authenticated` + contexto)

### 8.4 Isolamento: Frontend vs Backend vs Banco

| Camada | Isolamento |
|--------|------------|
| **Frontend (painel)** | Header `X-Project-Id` define projeto — mas usuário admin vê todos os projetos |
| **Backend (admin-api)** | `requireProject` valida `X-Project-Id` — operações admin limitadas ao projeto |
| **API Pública** | Token define `project_id` + `schema_name` — **isolamento físico por schema** |
| **Banco (RLS)** | `withRlsContext` + policies — **isolamento por linha** se regras existirem |

**Conclusão:** Isolamento entre projetos é **real no banco** (schemas separados). Isolamento entre empresas **não existe** (RLS por empresa não implementado).

---

## 9. SISTEMA DE PROJETOS

### 9.1 Estrutura Atual

| Conceito | Implementação |
|----------|---------------|
| **Projeto = App** | Cada projeto tem schema dedicado `proj_<slug>` |
| **Identificação** | `id` (UUID), `slug` (unique), `schema_name` (unique), `public_key` (UUID) |
| **Isolamento de dados** | **Físico** — schemas PostgreSQL separados |
| **API Keys** | Por projeto (`api_tokens.project_id`) |
| **Data API** | Habilitada por projeto (`project_api_settings.data_api_enabled`) |
| **Auth Service nativo** | `/public/auth/:project/*` — usuários na tabela `proj_*.users` (scrypt, token_version) |
| **Tabelas expostas** | `project_api_exposed_tables` (por projeto) |
| **RLS** | Regras por projeto (`rls_rules.project_id`) |
| **Migrações** | Por projeto (`sql_migrations.project_id`) |
| **Option sets** | Por projeto (`option_sets.project_id`) |
| **Arquivos** | Por projeto (`files.project_id`) |
| **Filas** | Por projeto (`tasks.project_id`) |

### 9.2 Diferença: Isolamento entre Projetos vs Empresas

| Aspecto | Entre Projetos | Entre Empresas (mesmo projeto) |
|---------|----------------|--------------------------------|
| **Nível** | Schema PostgreSQL | Linha (RLS) — **não implementado** |
| **Identificação** | `schema_name` / `project_id` | `tenant_id` / `company_id` — **não usado** |
| **API Keys** | Uma por projeto | Não existe — token vê todo o projeto |
| **Usuários nativos** | Tabela `users` por schema | Tabela única `users` por projeto |
| **RLS** | Não necessária (isolamento físico) | Necessária — **ausente** |
| **Admin painel** | Seleciona projeto via `X-Project-Id` | Não há selector de empresa |

---

## 10. MIGRATIONS E MANUTENÇÃO

### 10.1 Sistema de Migrações

| Tipo | Localização | Execução |
|------|-------------|----------|
| **Init global** | `docker/postgres/init.sql` | Container startup (apenas banco novo) |
| **Migrações idempotentes (admin-api)** | `services/admin-api/src/db/migrate.ts` → `runMigrations()` | Startup do admin-api (sempre) |
| **Migrações SQL por projeto** | Painel → `POST /admin/api/migrations` | Sob demanda, por projeto, em transação no schema do projeto |
| **Exportação de schema** | `GET /admin/api/migrations/export` | Gera DDL do schema do projeto (sem `users` nativa) |

### 10.2 Características das Migrações SQL por Projeto

- **Validação estrita** (`assertSafeStatement`): bloqueia `CREATE/DROP DATABASE/ROLE`, `DROP/ALTER SCHEMA`, controle de transação, `SET ROLE/SEARCH_PATH`, `COPY PROGRAM`, `lo_*`, `pg_read_file`, `CREATE/DROP EXTENSION`, referências a `livre_auth` ou schemas de outros projetos
- **Execução:** `SET LOCAL search_path TO <schema_projeto>, public` + transação com `statement_timeout=120s`
- **Pós-processamento:** `ensureProjectSchema` (adiciona campos built-in, grants)
- **Idempotência:** `UNIQUE(project_id, filename) WHERE status='success'` — não reaplica sucesso; erros podem ser corrigidos e reexecutados

### 10.3 Provisionamento de Projeto

1. `POST /admin/api/projects` → gera `slug`, `schema_name` (`proj_<slug>`)
2. `ensureProjectSchema(schema_name)` → cria schema, grants, tabela `users` nativa, campos built-in
3. Insere em `livre_auth.projects` + `project_api_settings` (defaults)
4. Retorna `project` com `public_key`, `schema_name`

### 10.4 Aplicação de Nova Política de Segurança a Todos Projetos

**Não é automático.** Cada projeto tem suas próprias regras RLS (`rls_rules`), migrações (`sql_migrations`), tabelas expostas (`project_api_exposed_tables`). Para aplicar uma mudança global:
- Migração global: editar `migrate.ts` → roda no startup do admin-api (apenas tabelas globais)
- Migração por projeto: precisa rodar SQL em **cada schema** (via painel ou script)
- RLS: regras são por projeto — não há "policy global" que propague

---

## 11. DIAGNÓSTICO DE MATURIDADE

| Recurso | Situação Atual | Problema | Recomendação | Prioridade |
|---------|----------------|----------|--------------|------------|
| **Autenticação JWT + Refresh rotativo** | ✅ IMPLEMENTADO E FUNCIONAL | — | Manter | — |
| **Setup inicial (primeiro admin)** | ✅ IMPLEMENTADO E FUNCIONAL | — | Manter | — |
| **Recuperação de senha (email)** | ✅ IMPLEMENTADO E FUNCIONAL | Depende de SMTP configurado | Testar em produção | Média |
| **Bloqueio/desbloqueio usuário** | ✅ IMPLEMENTADO E FUNCIONAL | Revoga sessões corretamente | Manter | — |
| **Admin: gestão de usuários/sessões** | ✅ IMPLEMENTADO E FUNCIONAL | — | Manter | — |
| **Projetos (schemas isolados)** | ✅ IMPLEMENTADO E FUNCIONAL | Isolamento físico forte | Manter | — |
| **API Pública de dados (GET/POST/PATCH/DELETE)** | ✅ IMPLEMENTADO E FUNCIONAL | Filtros, ordenação, cursor, select, transações, RPC | Manter + expandir | — |
| **API Keys por projeto + escopos** | ✅ IMPLEMENTADO E FUNCIONAL | Tokens legados sem escopo = acesso total | Migrar tokens legados | Alta |
| **RLS dinâmica por regras** | ⚠️ IMPLEMENTADO PARCIALMENTE | Sem regras = RLS desligado; não há validação de empresa; contexto tenant vem do token | Implementar RLS obrigatória por padrão; adicionar validação `company_members` | **Crítica** |
| **Isolamento multiempresa (tenant)** | ❌ NÃO IMPLEMENTADO | Tabela `tenants` existe mas não é usada; sem `company_members`; RLS não filtra por empresa | Definir arquitetura (ver seção 12) | **Crítica** |
| **Convites de usuários/empresas** | ❌ NÃO IMPLEMENTADO | — | Implementar fluxo convite→aceite→vinculação | Alta |
| **Aprovação/bloqueio de empresas** | ❌ NÃO IMPLEMENTADO | Apenas `tenants.active` booleano | Implementar workflow | Média |
| **RBAC/ABAC granular** | ❌ NÃO IMPLEMENTADO | Apenas `role` string + `permissions` JSONB livre | Implementar tabela de roles/permissões | Média |
| **Worker de filas (tasks)** | ✅ IMPLEMENTADO E FUNCIONAL | `FOR UPDATE SKIP LOCKED`, backoff, retry | Manter | — |
| **Idempotência (Idempotency-Key)** | ✅ IMPLEMENTADO E FUNCIONAL | Cobertura: insert/update/delete/rpc/transaction | Manter | — |
| **Migrações SQL por projeto** | ✅ IMPLEMENTADO E FUNCIONAL | Validação rigorosa, pós-processamento | Manter | — |
| **Exportação/importação de schema** | ✅ IMPLEMENTADO E FUNCIONAL | Gera DDL reaplicável | Manter | — |
| **Auditoria (audit_log)** | ⚠️ IMPLEMENTADO PARCIALMENTE | Escrito em operações públicas (insert/update/delete/rpc), **não em operações admin** | Estender para admin-api | Média |
| **Rate limiting** | ⚠️ IMPLEMENTADO PARCIALMENTE | Auth-service: 60/min/IP. Admin-api: 300/min por token/IP. **Sem Redis** | Adicionar Redis opcional para rate limit distribuído | Média |
| **Logs estruturados (Pino JSON)** | ❌ NÃO IMPLEMENTADO | Admin-api: `logger: false`. Auth: Pino texto. | Implementar Pino JSON com redação | Alta |
| **Métricas Prometheus (/metrics)** | ❌ NÃO IMPLEMENTADO | — | Adicionar `prom-client` | Média |
| **Backup automatizado + verificação** | ❌ NÃO IMPLEMENTADO | Scripts manuais, sem cron, sem teste restauração | Implementar job + verificação | **Crítica** |
| **Testes automatizados** | ⚠️ IMPLEMENTADO PARCIALMENTE | 51 testes no admin-api (Vitest). **Zero no auth-service, panel, worker** | Expandir cobertura | Alta |
| **PostgREST exposto (schema public vazio)** | ⚠️ EXISTE, MAS NÃO ESTÁ SENDO UTILIZADO | Superfície de ataque desnecessária | Remover ou restringir ao `public` vazio | Média |
| **Grants perigosos (anon/authenticated → users)** | ❌ PRECISA DE CORREÇÃO | `GRANT SELECT ON livre_auth.users TO anon, authenticated` | Revogar — exporia hashes se schema mudasse | **Crítica** |

---

## 12. ARQUITETURA MULTIEMPRESA RECOMENDADA

### 12.1 Contexto Atual

- **Projetos** = isolamento físico (schemas `proj_*`) — **já funciona bem**
- **Empresas (tenants)** = conceito existe em `livre_auth.tenants` mas **não usado**
- **Objetivo:** Mesmo projeto (ex.: GROP) atende múltiplas empresas, cada uma com dados isolados

### 12.2 Comparação de Opções

| Critério | **1. Schema Compartilhado + company_id + RLS** | **2. Schema Separado por Empresa** | **3. Banco Separado por Empresa** |
|----------|------------------------------------------------|-------------------------------------|-----------------------------------|
| **Segurança** | ⚠️ RLS pode ser burlada por superuser; bug em policy = vazamento | ✅ Isolamento físico (schemas PG) | ✅ Isolamento total (instâncias PG) |
| **Escalabilidade** | ✅ Milhares de empresas em 1 schema | ⚠️ Limite prático ~1000 schemas/PG (catálogo) | ✅ Ilimitado (instâncias separadas) |
| **Performance** | ✅ Pool único, índices compartilhados | ✅ Pool único, catálogo maior | ⚠️ Pools separados, mais latência cross-db |
| **Complexidade** | ✅ Baixa (1 schema, RLS) | ⚠️ Média (DDL por empresa, migrações Nx) | ⚠️ Alta (provisionamento, backup, conexões) |
| **Manutenção** | ✅ Migração 1x aplica a todas | ⚠️ Migração Nx (pode paralelizar) | ⚠️ Migração Nx em N bancos |
| **Backup/Restauração** | ✅ `pg_dump` único | ✅ `pg_dump` por schema ou global | ⚠️ `pg_dump` por banco + coordenação |
| **Custos Operacionais** | ✅ Menor (1 DB) | ✅ Baixo (1 DB, mais schemas) | ❌ Alto (N instâncias, memória, CPU) |
| **RLS Necessária?** | **Sim — obrigatória** | Não (isolamento físico) | Não (isolamento físico) |
| **Compatível c/ Atual?** | ✅ Requer adicionar `company_id` + policies | ⚠️ Requer refatorar `ensureProjectSchema` + provisionamento | ❌ Quebra arquitetura atual |

### 12.3 Recomendação: **Opção 1 (Schema Compartilhado + company_id + RLS Obrigatória)**

**Justificativa:**
1. **Aproveita arquitetura existente** — projetos já usam schemas isolados; adicionar `company_id` dentro do schema do projeto é evolução natural
2. **Custo/benefício** — menor complexidade operacional, atende milhares de empresas/projeto
3. **RLS já existe** — mecanismo `withRlsContext` + `applyRlsPolicies` já funciona; basta tornar **obrigatória** e basear em `company_members`
4. **Migração incremental** — pode ser aplicada projeto a projeto via migrações SQL
5. **PostgreSQL 16** suporta RLS performática com índices parciais

### 12.4 Implementação Detalhada (Opção 1)

#### A. Novas Tabelas / Colunas

```sql
-- No schema do projeto (proj_*)
ALTER TABLE <tabela> ADD COLUMN IF NOT EXISTS company_id uuid;

-- Tabela de vinculação usuário ↔ empresa (dentro do projeto)
CREATE TABLE IF NOT EXISTS proj_*.company_members (
    id              uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id         uuid NOT NULL REFERENCES proj_*.users(id) ON DELETE CASCADE,
    company_id      uuid NOT NULL REFERENCES livre_auth.tenants(id) ON DELETE CASCADE,
    role            varchar(50) NOT NULL DEFAULT 'member',
    permissions     jsonb DEFAULT '{}',
    active          boolean DEFAULT TRUE,
    created_at      timestamptz DEFAULT NOW(),
    UNIQUE (user_id, company_id)
);

-- Índices para RLS
CREATE INDEX idx_company_members_user ON proj_*.company_members(user_id);
CREATE INDEX idx_company_members_company ON proj_*.company_members(company_id);
```

#### B. RLS Policy Padrão (company_id)

```sql
-- Policy gerada automaticamente para TODAS as tabelas com company_id
CREATE POLICY company_isolation ON proj_*.<tabela>
    FOR ALL TO authenticated
    USING (
        company_id = current_setting('app.current_company_id', true)::uuid
        AND EXISTS (
            SELECT 1 FROM proj_*.company_members cm
            WHERE cm.user_id = current_setting('app.current_user_id', true)::uuid
              AND cm.company_id = current_setting('app.current_company_id', true)::uuid
              AND cm.active = TRUE
        )
    )
    WITH CHECK (
        company_id = current_setting('app.current_company_id', true)::uuid
    );
```

#### C. Contexto na Requisição (withRlsContext)

```typescript
// Token da API deve carregar company_id (além de user_id/tenant_id)
async function withRlsContext(tokenRow, fn) {
  await sql.begin(async (tx) => {
    await tx`SET LOCAL ROLE authenticated`;
    if (tokenRow.context_user_id) {
      await tx`SELECT set_config('app.current_user_id', ${tokenRow.context_user_id}, true)`;
    }
    if (tokenRow.context_company_id) {  // NOVO
      await tx`SELECT set_config('app.current_company_id', ${tokenRow.context_company_id}, true)`;
    }
    return fn(tx);
  });
}
```

#### D. API Keys por Empresa

- `api_tokens` ganha `context_company_id` (além de `context_user_id`, `context_tenant_id`)
- Painel permite criar token **escopado a uma empresa** (além de token geral do projeto)
- Token com `context_company_id` → só acessa dados dessa empresa (RLS enforce)

#### E. Fluxo de Provisionamento de Empresa

1. Admin cria empresa no painel → insere em `livre_auth.tenants` (project_id, name, slug, schema_name=proj_*, config)
2. Sistema roda migração para adicionar `company_id` + índices nas tabelas do projeto (se primeira empresa)
3. Admin convida usuários → `company_members` preenchido
4. API Keys podem ser criadas com `context_company_id` para integrações específicas

---

## 13. PLANO DE IMPLEMENTAÇÃO POR FASES

### Fase 0 — Preparação e Segurança (1-2 semanas)

| Item | Descrição |
|------|-----------|
| 0.1 | Revogar `GRANT SELECT ON livre_auth.users TO anon, authenticated` (crítico) |
| 0.2 | Remover/desabilitar PostgREST ou restringir a schema `public` vazio com firewall |
| 0.3 | Implementar Pino JSON logs com redação (auth-service, admin-api, worker) |
| 0.4 | Adicionar métricas Prometheus (`/metrics` protegido) |
| 0.5 | Backup automatizado + verificação de integridade + teste de restauração |
| 0.6 | Migrar tokens legados (sem `permissions`) para escopos explícitos |

### Fase 1 — Fundação Multiempresa (3-4 semanas)

| Item | Descrição |
|------|-----------|
| 1.1 | Adicionar `company_id` (UUID) em todas as tabelas dos schemas `proj_*` (migração idempotente) |
| 1.2 | Criar tabela `company_members` em cada schema de projeto (via `ensureProjectSchema` atualizado) |
| 1.3 | Tornar RLS **obrigatória** para tabelas com `company_id` — `ENABLE ROW LEVEL SECURITY` sempre, policy padrão `company_isolation` |
| 1.4 | Atualizar `withRlsContext` para injetar `app.current_company_id` |
| 1.5 | Atualizar `api_tokens`: adicionar `context_company_id`, validar pertencimento via `company_members` |
| 1.6 | Painel: CRUD de empresas (tenants) + gestão de membros (`company_members`) |
| 1.7 | Painel: criar API Key escopada a empresa |

### Fase 2 — Validação e Endurecimento (2-3 semanas)

| Item | Descrição |
|------|-----------|
| 2.1 | Testes de penetração RLS: tentar bypass com superuser, tokens cruzados, SQL injection |
| 2.2 | Auditoria completa: `audit_log` em todas as operações (admin + pública) |
| 2.3 | Rate limit distribuído com Redis (opcional, fallback in-memory) |
| 2.4 | Documentação de rotação de segredos (`JWT_SECRET`, `EMAIL_ENCRYPTION_KEY`, senhas SMTP) |
| 2.5 | Testes automatizados: auth-service, worker, panel (Vitest + Postgres efêmero) |

### Fase 3 — Funcionalidades SaaS (4-6 semanas)

| Item | Descrição |
|------|-----------|
| 3.1 | Fluxo de convites: email → token → aceite → `company_members` |
| 3.2 | Workflow de aprovação de empresas (pending → approved → active) |
| 3.3 | Bloqueio/suspensão de empresas (cascata: revoga tokens, desabilita API) |
| 3.4 | RBAC granular: tabela `roles` + `permissions` + `role_permissions` por projeto |
| 3.5 | Multi-tenancy no Auth nativo (`/public/auth/:project/*`) — `company_id` no signup/login |
| 3.6 | White-label: config por empresa (domínio customizado, branding, SMTP próprio) |

### Fase 4 — Observabilidade e Operação (Contínuo)

| Item | Descrição |
|------|-----------|
| 4.1 | Dashboard Grafana: RPS, latência p95, erros, tarefas, RLS hits, conexões PG |
| 4.2 | Alertas: backup falhou, restauração testada, disco > 80%, tasks falhando |
| 4.3 | Runbooks: recuperação de desastre, rotação de chaves, escala de worker |
| 4.4 | Chaos engineering: matar worker, matar PG primary, simular latência |

---

## 14. RISCOS E DEPENDÊNCIAS

| Risco | Probabilidade | Impacto | Mitigação |
|-------|---------------|---------|-----------|
| **RLS burlada por bug em policy** | Média | Crítico (vazamento cross-company) | Testes automatizados de RLS em CI; policy única gerada por código; auditoria externa |
| **Superuser (admin-api/worker) ignora RLS** | Alta | Alto | Operações admin logadas em `audit_log`; princípio menor privilégio: criar role `admin_api_user` sem BYPASSRLS para rotinas automatizadas |
| **Migração `company_id` em tabelas grandes** | Baixa | Médio (lock exclusivo) | Usar `ALTER TABLE ... ADD COLUMN ... DEFAULT uuid_nil()` + backfill assíncrono + `VALIDATE CONSTRAINT` depois |
| **Limite de schemas no PostgreSQL** | Baixa | Médio | Monitorar `pg_namespace` count; Opção 2 (schema/empresa) só se >500 empresas/projeto |
| **Performance RLS com muitas empresas** | Média | Médio | Índices parciais `WHERE company_id = ...`; `SET enable_partitionwise_join = on`; particionamento nativo se >10k empresas |
| **Token de API vazado dá acesso à empresa inteira** | Média | Alto | Escopos (`read`/`write`/`rpc`); expiração opcional; rotação periódica; IP allowlist opcional |
| **Dependência de MinIO para arquivos** | Baixa | Médio | Backup de metadados em `files`; arquivos versionados no bucket |
| **Falta de testes automatizados** | Atual | Alto | Expandir suite Vitest; CI/CD obrigatório no merge |

---

## 15. ARQUIVOS E COMPONENTES ENVOLVIDOS

### 15.1 Arquivos Críticos para Multiempresa

| Arquivo | Papel | Alterações Necessárias |
|---------|-------|------------------------|
| `docker/postgres/init.sql` | Schema global + roles | Revogar grant perigoso; adicionar `company_members` template? |
| `services/admin-api/src/db/project-schema.ts` | `ensureProjectSchema` | Adicionar `company_id` + índices + `company_members` table em novos projetos |
| `services/admin-api/src/db/migrate.ts` | `runMigrations` | Backfill `company_id` em projetos existentes; criar `company_members` |
| `services/admin-api/src/index.ts` | Admin API + Public API | `withRlsContext` → injetar `current_company_id`; `requireApiToken` → validar `context_company_id` via `company_members` |
| `services/admin-api/src/services/public-query.ts` | Parser de query | Manter — já valida colunas; `company_id` será filtrado automaticamente pela RLS |
| `services/auth/src/services/auth.service.ts` | Auth Service | Opcional: suportar `company_id` no login nativo do projeto (`/public/auth/:project/*`) |
| `services/worker/src/index.ts` | Worker | Injetar `current_company_id` se task tiver contexto de empresa |
| `panel/src/lib/data-api.ts` | Frontend Data API | Adicionar selector de empresa no painel; passar `X-Company-Id` header? |
| `panel/src/app/database/*` | Painel Database UI | UI para gerenciar empresas, membros, RLS por empresa |

### 15.2 Novos Arquivos Sugeridos

| Arquivo | Descrição |
|---------|-----------|
| `services/admin-api/src/services/company.ts` | Lógica de empresas: CRUD, membros, validação de pertencimento |
| `services/admin-api/src/middleware/company.ts` | Middleware para validar `X-Company-Id` + token scope |
| `services/admin-api/src/db/company-migrations.ts` | Migrações específicas para adicionar `company_id` + policies |
| `panel/src/app/companies/*` | Páginas do painel para gestão multiempresa |

---

## 16. CONCLUSÃO

O **Livre Backend** possui uma base sólida e bem arquitetada para uma plataforma **multi-projeto** (BaaS). O isolamento por schema PostgreSQL é robusto, a API pública é rica em recursos (filtros, transações, RPC, idempotência), e a autenticação é segura.

**O gap principal para SaaS multiempresa** é a **ausência de isolamento lógico por empresa dentro do projeto**. A tabela `tenants` existe mas é ornamental; não há `company_members`, não há `company_id` nas tabelas de dados, e a RLS — embora implementada — não filtra por empresa.

**Recomendação final:** Implementar **Opção 1 (Schema Compartilhado + company_id + RLS Obrigatória)** de forma incremental, começando pela Fase 0 (segurança crítica) e Fase 1 (fundação multiempresa). A arquitetura atual suporta essa evolução sem breaking changes nos projetos existentes, desde que as migrações sejam idempotentes e a RLS seja aplicada progressivamente.

---

*Relatório gerado em 2026-11-26 — Análise somente leitura do repositório `livre_backend` v0.4.0*