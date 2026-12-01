import { sql } from './pool.js';
import { ensureProjectSchema } from './project-schema.js';
import { encryptSecret } from '../utils/secret-box.js';

/**
 * Migrações idempotentes aplicadas na inicialização do admin-api.
 * Necessário porque o init.sql do Postgres só roda em bancos novos.
 */
export async function runMigrations() {
  // ── Option sets ────────────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.option_sets (
      id          uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      name        varchar(120) UNIQUE NOT NULL,
      label       varchar(120),
      description text,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.option_set_options (
      id            uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      option_set_id uuid NOT NULL REFERENCES livre_auth.option_sets(id) ON DELETE CASCADE,
      display       text NOT NULL,
      sort_order    int  NOT NULL DEFAULT 0,
      metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at    timestamptz NOT NULL DEFAULT now(),
      UNIQUE (option_set_id, display)
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_option_set_options_set
      ON livre_auth.option_set_options(option_set_id, sort_order)
  `;

  // ── Arquivos (metadados do storage) ────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.files (
      id             uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      bucket         text NOT NULL,
      object_key     text UNIQUE NOT NULL,
      file_name      text NOT NULL,
      mime_type      text,
      size_bytes     bigint,
      status         text NOT NULL DEFAULT 'ready',
      is_private     boolean NOT NULL DEFAULT true,
      uploaded_by    uuid REFERENCES livre_auth.users(id) ON DELETE SET NULL,
      attached_table text,
      attached_id    uuid,
      created_at     timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_files_created
      ON livre_auth.files(created_at DESC)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_files_attached
      ON livre_auth.files(attached_table, attached_id)
  `;

  // ── API pública (Data API + tokens) ────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.api_settings (
      id                        int PRIMARY KEY DEFAULT 1,
      data_api_enabled          boolean NOT NULL DEFAULT false,
      workflow_api_enabled      boolean NOT NULL DEFAULT false,
      workflow_root_url         text,
      use_display_instead_of_id boolean NOT NULL DEFAULT false,
      hide_swagger              boolean NOT NULL DEFAULT false,
      updated_at                timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT api_settings_singleton CHECK (id = 1)
    )
  `;

  await sql`
    INSERT INTO livre_auth.api_settings (id) VALUES (1)
    ON CONFLICT (id) DO NOTHING
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.api_exposed_tables (
      table_name text PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.api_tokens (
      id           uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      name         text NOT NULL,
      token_prefix text NOT NULL,
      token_hash   text NOT NULL,
      created_at   timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked      boolean NOT NULL DEFAULT false
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_api_tokens_hash
      ON livre_auth.api_tokens(token_hash)
  `;

  // Contexto opcional por token (para regras RLS com "usuário/tenant atual")
  await sql`ALTER TABLE livre_auth.api_tokens ADD COLUMN IF NOT EXISTS context_user_id uuid`;
  await sql`ALTER TABLE livre_auth.api_tokens ADD COLUMN IF NOT EXISTS context_tenant_id uuid`;

  // ── Fase 7: escopos de token da API pública ───────────────────
  // Tokens novos podem receber escopos (read/write/rpc/auth). Tokens legados
  // sem escopo continuam com acesso total (compatibilidade com clientes ativos).
  await sql`ALTER TABLE livre_auth.api_tokens ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT '{}';`;

  // ── Fase 7: revoga SELECT amplo sobre usuários para anon/authenticated ──
  await sql`REVOKE SELECT ON livre_auth.users FROM anon, authenticated`;

  // ── Papel do usuário da plataforma (admin/user) ───────────────
  // Bancos criados por versões antigas do init.sql não tinham esta coluna.
  await sql`ALTER TABLE livre_auth.users ADD COLUMN IF NOT EXISTS role varchar(50) NOT NULL DEFAULT 'user'`;

  // ── RLS (regras de privacidade por linha) ──────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.rls_rules (
      id         uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      table_name text NOT NULL,
      field      text NOT NULL,
      operator   text NOT NULL,
      value      text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_rls_rules_table
      ON livre_auth.rls_rules(table_name)
  `;

  // ── Projetos: cada projeto tem seu próprio schema (database lógico) ──
  await sql`ALTER TABLE livre_auth.projects ADD COLUMN IF NOT EXISTS schema_name varchar(63)`;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_schema_name
      ON livre_auth.projects(schema_name) WHERE schema_name IS NOT NULL
  `;

  // Metadados passam a ser isolados por projeto.
  await sql`ALTER TABLE livre_auth.option_sets ADD COLUMN IF NOT EXISTS project_id uuid`;
  // O nome do option set era único globalmente; agora é único por projeto.
  await sql`ALTER TABLE livre_auth.option_sets DROP CONSTRAINT IF EXISTS option_sets_name_key`;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_option_sets_project_name
      ON livre_auth.option_sets(project_id, name)
  `;

  await sql`ALTER TABLE livre_auth.files ADD COLUMN IF NOT EXISTS project_id uuid`;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_files_project
      ON livre_auth.files(project_id, created_at DESC)
  `;

  await sql`ALTER TABLE livre_auth.api_tokens ADD COLUMN IF NOT EXISTS project_id uuid`;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_api_tokens_project
      ON livre_auth.api_tokens(project_id)
  `;

  await sql`ALTER TABLE livre_auth.rls_rules ADD COLUMN IF NOT EXISTS project_id uuid`;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_rls_rules_project
      ON livre_auth.rls_rules(project_id, table_name)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.project_api_settings (
      project_id                uuid PRIMARY KEY,
      data_api_enabled          boolean NOT NULL DEFAULT false,
      workflow_api_enabled      boolean NOT NULL DEFAULT false,
      workflow_root_url         text,
      use_display_instead_of_id boolean NOT NULL DEFAULT false,
      hide_swagger              boolean NOT NULL DEFAULT false,
      updated_at                timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.project_api_exposed_tables (
      project_id uuid NOT NULL,
      table_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (project_id, table_name)
    )
  `;

  // ── Allowlist de funções RPC expostas na API pública ───────
  // Só funções explicitamente liberadas podem ser executadas por um token.
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.project_rpc_allowed (
      project_id   uuid NOT NULL REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      function_name text NOT NULL,
      created_at   timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (project_id, function_name)
    )
  `;

  // Atalho para consultar a allowlist do projeto a partir do token da API.
  await sql`
    CREATE INDEX IF NOT EXISTS idx_project_rpc_allowed_project
      ON livre_auth.project_rpc_allowed (project_id)
  `;

  // ── Tabela de chaves de idempotência ───────────────────────────
  // Permite que clientes evitem duplicação em retentativas de rede.
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.idempotency_keys (
      id             uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      project_id     uuid NOT NULL REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      key            text NOT NULL,
      endpoint       text NOT NULL,
      request_hash   text NOT NULL,
      status         text NOT NULL DEFAULT 'in_progress',
      response       jsonb,
      created_at     timestamptz NOT NULL DEFAULT now(),
      completed_at   timestamptz,
      UNIQUE (project_id, key)
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_idempotency_keys_project
      ON livre_auth.idempotency_keys (project_id)
  `;

  // ── SQL migrations (arquivos .sql enviados pelo painel) ────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.sql_migrations (
      id          uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      project_id  uuid NOT NULL REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      filename    text NOT NULL,
      checksum    text NOT NULL,
      sql_text    text NOT NULL,
      status      text NOT NULL DEFAULT 'running',
      statements  int NOT NULL DEFAULT 0,
      duration_ms int,
      error       text,
      executed_at timestamptz,
      created_at  timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_sql_migrations_project
      ON livre_auth.sql_migrations(project_id, created_at DESC)
  `;

  // Uma mesma migration bem-sucedida não pode ser aplicada duas vezes.
  // Migrations com erro continuam livres para correção e nova tentativa.
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sql_migrations_applied
      ON livre_auth.sql_migrations(project_id, filename)
      WHERE status = 'success'
  `;

  // ── Email settings (panel-level, singleton) ──────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.email_settings (
      id int PRIMARY KEY DEFAULT 1,
      smtp_host text NOT NULL DEFAULT '',
      smtp_port integer NOT NULL DEFAULT 587,
      smtp_username text NOT NULL DEFAULT '',
      smtp_password text NOT NULL DEFAULT '',
      from_name text NOT NULL DEFAULT '',
      from_email text NOT NULL DEFAULT '',
      encryption text NOT NULL DEFAULT 'tls',
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT email_settings_singleton CHECK (id = 1)
    )
  `;

  await sql`
    INSERT INTO livre_auth.email_settings (id) VALUES (1)
    ON CONFLICT (id) DO NOTHING
  `;

  // Per-project email settings
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.project_email_settings (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      project_id uuid UNIQUE NOT NULL REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      smtp_host text NOT NULL DEFAULT '',
      smtp_port integer NOT NULL DEFAULT 587,
      smtp_username text NOT NULL DEFAULT '',
      smtp_password text NOT NULL DEFAULT '',
      from_name text NOT NULL DEFAULT '',
      from_email text NOT NULL DEFAULT '',
      encryption text NOT NULL DEFAULT 'tls',
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  // ── Backfill: cifra senhas SMTP legadas (texto puro) ────────
  // Idempotente: só atua em valores que ainda não usam o prefixo enc:v1:.
  const plainPanel = (await sql`
    SELECT id, smtp_password FROM livre_auth.email_settings
    WHERE smtp_password <> '' AND smtp_password NOT LIKE 'enc:v1:%'
  `) as any[];
  for (const row of plainPanel) {
    await sql`
      UPDATE livre_auth.email_settings
      SET smtp_password = ${encryptSecret(row.smtp_password)}
      WHERE id = ${row.id}
    `;
  }

  const plainProjects = (await sql`
    SELECT id, smtp_password FROM livre_auth.project_email_settings
    WHERE smtp_password <> '' AND smtp_password NOT LIKE 'enc:v1:%'
  `) as any[];
  for (const row of plainProjects) {
    await sql`
      UPDATE livre_auth.project_email_settings
      SET smtp_password = ${encryptSecret(row.smtp_password)}
      WHERE id = ${row.id}
    `;
  }

  // ── Backfill: garante um schema para projetos antigos ───────
  const sanitize = (value: string) => {
    const base = String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 45);
    return base.replace(/^[0-9]/, 'p$&') || 'app';
  };

  const oldProjects = (await sql`
    SELECT id, slug, schema_name FROM livre_auth.projects
  `) as any[];

  for (const project of oldProjects) {
    let schemaName = project.schema_name as string | null;
    if (!schemaName) {
      const base = 'proj_' + sanitize(project.slug || project.id);
      schemaName = base;
      let attempt = 1;
      // Garante unicidade do nome do schema.
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const [clash] = (await sql`
          SELECT 1 FROM livre_auth.projects
          WHERE schema_name = ${schemaName} AND id <> ${project.id}
          LIMIT 1
        `) as any[];
        if (!clash) break;
        schemaName = `${base}_${++attempt}`;
      }
      await sql`
        UPDATE livre_auth.projects SET schema_name = ${schemaName}
        WHERE id = ${project.id}
      `;
    }

    // Cria/atualiza o schema do projeto e a tabela nativa `users`.
    // Também adiciona os campos embutidos às tabelas existentes.
    await ensureProjectSchema(schemaName);
  }

  // ── Fase 5: tabela de tasks (fila de execução) ────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.tasks (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      project_id uuid NOT NULL REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      name text NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      context_user_id uuid,
      context_tenant_id uuid,
      status text NOT NULL DEFAULT 'pending',
      attempts int NOT NULL DEFAULT 0,
      max_attempts int NOT NULL DEFAULT 3,
      last_error text,
      run_at timestamptz NOT NULL DEFAULT now(),
      locked_until timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_tasks_pending
      ON livre_auth.tasks (status, run_at)
      WHERE status = 'pending'
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_tasks_project_status
      ON livre_auth.tasks (project_id, status)
  `;

  // tasks.project_id passa a aceitar NULL (tarefas de sistema, ex.: backups).
  await sql`
    ALTER TABLE livre_auth.tasks
      ALTER COLUMN project_id DROP NOT NULL
  `;

  // ── Fase 6: módulo de backups (jobs, arquivos, schedules, config, logs) ──

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.backup_jobs (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      task_id uuid,
      type text NOT NULL,
      name text NOT NULL,
      project_id uuid REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      schema_name text,
      status text NOT NULL DEFAULT 'pending',
      destination text NOT NULL DEFAULT 'local',
      file_key text,
      size_bytes bigint,
      sha256 text,
      pg_version text,
      error text,
      duration_ms int,
      context_user_id uuid,
      run_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz,
      finished_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_backup_jobs_status
      ON livre_auth.backup_jobs (status, created_at DESC)
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_backup_jobs_project_status
      ON livre_auth.backup_jobs (project_id, status)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.backup_files (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      job_id uuid NOT NULL REFERENCES livre_auth.backup_jobs(id) ON DELETE CASCADE,
      bucket text NOT NULL,
      object_key text NOT NULL,
      size_bytes bigint,
      sha256 text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.backup_schedules (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      name text NOT NULL,
      type text NOT NULL DEFAULT 'full',
      enabled boolean NOT NULL DEFAULT true,
      frequency text NOT NULL DEFAULT 'daily',
      time text NOT NULL DEFAULT '03:00',
      day_of_week int,
      day_of_month int,
      schemas jsonb NOT NULL DEFAULT '[]'::jsonb,
      project_id uuid REFERENCES livre_auth.projects(id) ON DELETE CASCADE,
      destination text NOT NULL DEFAULT 'local',
      retention_days int NOT NULL DEFAULT 7,
      status text NOT NULL DEFAULT 'active',
      last_run_at timestamptz,
      next_run_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.backup_configurations (
      id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      destination text NOT NULL DEFAULT 'local',
      retention_days int NOT NULL DEFAULT 7,
      encryption_enabled boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    INSERT INTO livre_auth.backup_configurations (id, destination, retention_days, encryption_enabled)
    SELECT 1, 'local', 7, false
    WHERE NOT EXISTS (SELECT 1 FROM livre_auth.backup_configurations WHERE id = 1)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.backup_logs (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      job_id uuid REFERENCES livre_auth.backup_jobs(id) ON DELETE CASCADE,
      level text NOT NULL DEFAULT 'info',
      message text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS livre_auth.backup_storage_destinations (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      name text NOT NULL UNIQUE,
      type text NOT NULL,
      endpoint text,
      bucket text,
      prefix text NOT NULL DEFAULT '',
      region text,
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
}
