// Livre Backend — © 2026 Anderson · https://zeroboot.com.br
import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import pino from 'pino';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import {
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { sql } from './db/pool.js';
import { signToken, verifyToken } from './utils/crypto.js';
import { decryptSecret, encryptSecret, normalizeIncomingPassword } from './utils/secret-box.js';
import { hashPassword, verifyPassword, verifyAdminPassword } from './utils/password.js';
import {
  getPanelEmailSettingsRow,
  getProjectEmailSettingsRow,
  toPublicEmailSettings,
} from './services/email.js';
import { BUILTIN_FIELDS, USER_BUILTIN_FIELDS, ensureProjectSchema, resetProjectSchema } from './db/project-schema.js';
import { runMigrations } from './db/migrate.js';
import {
  deleteMigration,
  executeSqlMigration,
  exportProjectSchema,
  getMigration,
  listMigrations,
} from './services/sql-migrations.js';
import {
  BUCKET,
  MAX_UPLOAD_MB,
  ensureBucket,
  isAllowedMime,
  s3,
} from './services/storage.js';
import {
  QueryError,
  countModeFromHeader,
  nextCursorFromRow,
  parseListQuery,
  type ColumnMeta,
} from './services/public-query.js';
import {
  RpcError,
  assertRpcCallable,
  buildRpcCall,
  isValidFunctionName,
  parseBatchOperations,
} from './services/rpc.js';
import { withIdempotency, IdempotencyError } from './services/idempotency.js';
import { hasTokenScope } from './services/scopes.js';
import { writeAudit } from './services/audit.js';

// Logger Pino JSON com redação de campos sensíveis
const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-api-key"]',
      'req.headers.cookie',
      'req.body.password',
      'req.body.current_password',
      'req.body.new_password',
      'req.body.smtp_password',
      'req.body.token',
      'req.body.refresh_token',
      'req.body.access_token',
      'req.body.api_key',
      'req.body.secret',
      'req.body.password_hash',
      'req.body.*.password',
      'req.body.*.secret',
      'req.body.*.token',
      'res.headers["set-cookie"]',
      '*.smtp_password',
      '*.password_hash',
      '*.refresh_token',
      '*.access_token',
      '*.api_key',
      '*.secret',
    ],
    censor: '[REDACTED]',
  },
  formatters: {
    level: (label) => ({ level: label }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

const app = Fastify({
  loggerInstance: logger,
  bodyLimit: (MAX_UPLOAD_MB + 5) * 1024 * 1024,
  // Aceita tanto os caminhos internos ("/schema") quanto o caminho externo
  // com o prefixo do proxy ("/admin/api/schema"). Assim o serviço funciona
  // com ou sem "strip prefix" no proxy reverso (EasyPanel/Coolify/nginx).
  rewriteUrl: (req) => {
    const base = process.env.API_BASE_PATH || '/admin/api';
    const url = req.url || '/';
    if (url === base) return '/';
    if (url.startsWith(base + '/')) return url.slice(base.length);
    return url;
  },
});
const PORT = parseInt(process.env.PORT || '3002', 10);

// CORS restrito pela variável de ambiente (lista de origens; "*" liberado por padrão).
const corsOrigins = (process.env.CORS_ORIGINS || '*')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
await app.register(cors, {
  origin: corsOrigins.length === 1 && corsOrigins[0] === '*' ? true : corsOrigins,
  credentials: true,
});
await app.register(rateLimit, {
  max: parseInt(process.env.RATE_LIMIT_MAX || '300', 10),
  timeWindow: '1 minute',
  allowList: (req: any) => {
    const url = String(req?.raw?.url || req?.url || '').split('?')[0];
    return url.endsWith('/health');
  },
  keyGenerator: (req: any) => {
    const apiKey = req?.headers?.['x-api-key'];
    const auth = req?.headers?.authorization;
    const key =
      (typeof apiKey === 'string' && apiKey) ||
      (typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : '') ||
      req?.ip;
    return String(key || 'unknown');
  },
});
await app.register(multipart, {
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

// Auth middleware
app.addHook('preHandler', async (request, reply) => {
  if (request.url === '/health') return;
  // A API pública usa token próprio (X-API-Key / Bearer), validado na rota.
  if (request.url.startsWith('/public/')) return;

  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return reply.code(401).send({ error: 'Token não fornecido' });
  }
  try {
    const token = authHeader.slice(7);
    (request as any).user = await verifyToken(token);
  } catch {
    return reply.code(401).send({ error: 'Token inválido' });
  }
});

/**
 * Confere a senha do administrador logado (dono do token do painel).
 * Usada como confirmação em operações destrutivas (reset/exclusão de projeto).
 */
async function confirmAdminPassword(request: any, password: unknown): Promise<boolean> {
  const value = String(password ?? '');
  const userId = (request as any).user?.sub;
  if (!value || !userId) return false;

  const [admin] = (await sql`
    SELECT password_hash FROM livre_auth.users WHERE id = ${userId} LIMIT 1
  `) as any[];

  return verifyAdminPassword(value, admin?.password_hash);
}

/** Guard de permissão: operações de backup/restore exigem role admin. */
async function requireAdmin(request: any, reply: any): Promise<boolean> {
  const user = (request as any).user;
  if (user?.role !== 'admin') {
    reply.code(403).send({ error: 'Acesso não autorizado' });
    return false;
  }
  return true;
}

// Health
app.get('/health', async () => ({
  status: 'ok', service: 'admin-api', timestamp: new Date().toISOString()
}));

// Stats
app.get('/stats', async (request) => {
  const [projects] = await sql`SELECT COUNT(*)::int as count FROM livre_auth.projects`;
  const [users] = await sql`SELECT COUNT(*)::int as count FROM livre_auth.users`;
  const [sessions] = await sql`SELECT COUNT(*)::int as count FROM livre_auth.sessions WHERE revoked = FALSE AND expires_at > NOW()`;
  return { projects: projects.count, users: users.count, sessions: sessions.count };
});

// ============================================================
// EMAIL SETTINGS
// ============================================================

// GET panel-level email settings
// A senha SMTP nunca é devolvida; apenas o indicador smtp_password_configured.
app.get('/email-settings', async (request: any, reply) => {
  const row = await getPanelEmailSettingsRow();
  return { settings: toPublicEmailSettings(row) };
});

// PUT panel-level email settings
// A senha só é alterada quando um valor novo (não vazio e não máscara) é enviado.
app.put('/email-settings', async (request: any, reply) => {
  const body = request.body || {};
  // postgres.js não aceita `undefined`: campos ausentes viram NULL (COALESCE preserva).
  const nullable = <T,>(v: T | undefined): T | null => (v === undefined ? null : v);
  const smtp_host = nullable(body.smtp_host);
  const smtp_port = nullable(body.smtp_port);
  const smtp_username = nullable(body.smtp_username);
  const from_name = nullable(body.from_name);
  const from_email = nullable(body.from_email);
  const encryption = nullable(body.encryption);
  const newPassword = normalizeIncomingPassword(body.smtp_password);
  const encryptedPassword = newPassword === null ? null : encryptSecret(newPassword);

  await sql`
    UPDATE livre_auth.email_settings SET
      smtp_host = COALESCE(${smtp_host}, smtp_host),
      smtp_port = COALESCE(${smtp_port}, smtp_port),
      smtp_username = COALESCE(${smtp_username}, smtp_username),
      smtp_password = COALESCE(${encryptedPassword}, smtp_password),
      from_name = COALESCE(${from_name}, from_name),
      from_email = COALESCE(${from_email}, from_email),
      encryption = COALESCE(${encryption}, encryption),
      updated_at = NOW()
    WHERE id = 1
  `;

  const row = await getPanelEmailSettingsRow();
  return { settings: toPublicEmailSettings(row) };
});

// POST test email (panel-level)
app.post('/email-settings/test', async (request: any, reply) => {
  const body = request.body || {};
  const { to } = body;
  if (!to) {
    return reply.code(400).send({ error: 'Destinatário é obrigatório' });
  }

  // Senha em branco => usa a credencial já salva (permite testar sem redigitar).
  const stored = await getPanelEmailSettingsRow();
  const incomingPassword = normalizeIncomingPassword(body.smtp_password);
  const password = incomingPassword ?? decryptSecret(stored?.smtp_password || '');

  const smtp_host = body.smtp_host || stored?.smtp_host || '';
  if (!smtp_host) {
    return reply.code(400).send({ error: 'Servidor SMTP é obrigatório' });
  }

  try {
    const { testEmailSettings } = await import('./services/email.js');
    await testEmailSettings({
      smtp_host,
      smtp_port: Number(body.smtp_port) || stored?.smtp_port || 587,
      smtp_username: body.smtp_username ?? stored?.smtp_username ?? '',
      smtp_password: password,
      from_name: body.from_name ?? stored?.from_name ?? '',
      from_email: body.from_email ?? stored?.from_email ?? '',
      encryption: body.encryption || stored?.encryption || 'tls',
    }, to);
    return { ok: true, message: 'Email de teste enviado com sucesso' };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message || 'Falha ao enviar email de teste' });
  }
});

// GET per-project email settings
// A senha SMTP nunca é devolvida; apenas o indicador smtp_password_configured.
app.get('/email-settings/project', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const row = await getProjectEmailSettingsRow(ctx.projectId);
  return { settings: toPublicEmailSettings(row) };
});

// PUT per-project email settings
// A senha só é alterada quando um valor novo (não vazio e não máscara) é enviado.
app.put('/email-settings/project', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const body = request.body || {};
  // postgres.js não aceita `undefined`: campos ausentes viram NULL (COALESCE preserva).
  const nullable = <T,>(v: T | undefined): T | null => (v === undefined ? null : v);
  const smtp_host = nullable(body.smtp_host);
  const smtp_port = nullable(body.smtp_port);
  const smtp_username = nullable(body.smtp_username);
  const from_name = nullable(body.from_name);
  const from_email = nullable(body.from_email);
  const encryption = nullable(body.encryption);
  const newPassword = normalizeIncomingPassword(body.smtp_password);
  const encryptedPassword = newPassword === null ? null : encryptSecret(newPassword);

  await sql`
    INSERT INTO livre_auth.project_email_settings (project_id, smtp_host, smtp_port, smtp_username, smtp_password, from_name, from_email, encryption)
    VALUES (${ctx.projectId}, ${smtp_host ?? ''}, ${smtp_port ?? 587}, ${smtp_username ?? ''}, ${encryptedPassword ?? ''}, ${from_name ?? ''}, ${from_email ?? ''}, ${encryption ?? 'tls'})
    ON CONFLICT (project_id) DO UPDATE SET
      smtp_host = COALESCE(${smtp_host}, project_email_settings.smtp_host),
      smtp_port = COALESCE(${smtp_port}, project_email_settings.smtp_port),
      smtp_username = COALESCE(${smtp_username}, project_email_settings.smtp_username),
      smtp_password = COALESCE(${encryptedPassword}, project_email_settings.smtp_password),
      from_name = COALESCE(${from_name}, project_email_settings.from_name),
      from_email = COALESCE(${from_email}, project_email_settings.from_email),
      encryption = COALESCE(${encryption}, project_email_settings.encryption),
      updated_at = NOW()
  `;

  const row = await getProjectEmailSettingsRow(ctx.projectId);
  return { settings: toPublicEmailSettings(row) };
});

// POST test email (per-project)
app.post('/email-settings/project/test', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { to } = request.body || {};
  if (!to) return reply.code(400).send({ error: 'Destinatário é obrigatório' });

  try {
    const { sendProjectEmail } = await import('./services/email.js');
    await sendProjectEmail(ctx.projectId, to, 'Teste de email do projeto',
      '<h2>Configuração de email OK!</h2><p>Seu servidor SMTP está configurado corretamente para este projeto.</p>');
    return { ok: true, message: 'Email de teste enviado com sucesso' };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message || 'Falha ao enviar email de teste' });
  }
});

// Listar projetos
app.get('/projects', async () => {
  const projects = (await sql`
    SELECT id, name, slug, description, schema_name, public_key, active, created_at, updated_at
    FROM livre_auth.projects
    ORDER BY created_at DESC
  `) as any[];
  return { projects };
});

const slugify = (value: string) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'app';

// Criar projeto + schema dedicado (o "database" daquele projeto)
app.post('/projects', async (request: any, reply) => {
  const name = String(request.body?.name || '').trim();
  if (!name) return reply.code(400).send({ error: 'O nome da aplicação é obrigatório' });
  if (name.length > 120) {
    return reply.code(400).send({ error: 'O nome deve ter no máximo 120 caracteres' });
  }

  const baseSlug = slugify(request.body?.slug || name);
  let slug = baseSlug;
  let attempt = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const [clash] = (await sql`
      SELECT 1 FROM livre_auth.projects WHERE slug = ${slug} LIMIT 1
    `) as any[];
    if (!clash) break;
    slug = `${baseSlug}-${++attempt}`;
  }

  let schemaName = 'proj_' + slug.replace(/-/g, '_').replace(/[^a-z0-9_]/g, '_').slice(0, 45);
  if (!/^[a-z_]/.test(schemaName)) schemaName = 'p_' + schemaName;
  attempt = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const [clash] = (await sql`
      SELECT 1 FROM livre_auth.projects WHERE schema_name = ${schemaName} LIMIT 1
    `) as any[];
    if (!clash) break;
    schemaName = schemaName.replace(/_\d+$/, '') + `_${++attempt}`;
  }

  try {
    await ensureProjectSchema(schemaName);

    const [project] = (await sql`
      INSERT INTO livre_auth.projects (name, slug, schema_name, description)
      VALUES (${name}, ${slug}, ${schemaName}, ${request.body?.description || null})
      RETURNING id, name, slug, description, schema_name, public_key, active, created_at, updated_at
    `) as any[];

    await sql`
      INSERT INTO livre_auth.project_api_settings (project_id)
      VALUES (${project.id})
      ON CONFLICT (project_id) DO NOTHING
    `;

    return { project };
  } catch (err: any) {
    if (err?.code === '23505') {
      return reply.code(409).send({ error: 'Já existe um projeto com esse nome' });
    }
    return reply.code(400).send({ error: err.message });
  }
});

// Excluir projeto (schema dedicado + metadados vinculados)
app.delete('/projects/:id', async (request: any, reply) => {
  const id = String(request.params?.id || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return reply.code(400).send({ error: 'ID de projeto inválido' });
  }

  if (!(await confirmAdminPassword(request, request.body?.password))) {
    return reply.code(403).send({ error: 'Senha do administrador incorreta.' });
  }

  try {
    const result = await sql.begin(async (tx: any) => {
      const [project] = (await tx`
        SELECT id, name, slug, schema_name
        FROM livre_auth.projects
        WHERE id = ${id}
        FOR UPDATE
      `) as any[];
      if (!project) return null;

      // Objetos do storage (remoção best-effort após o commit).
      const files = (await tx`
        SELECT bucket, object_key FROM livre_auth.files WHERE project_id = ${id}
      `) as any[];

      // Metadados específicos do projeto.
      await tx`DELETE FROM livre_auth.project_api_exposed_tables WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.rls_rules WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.api_tokens WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.option_sets WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.files WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.project_api_settings WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.project_users WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.tenants WHERE project_id = ${id}`;
      await tx`DELETE FROM livre_auth.audit_log WHERE project_id = ${id}`;

      // Remove o "banco de dados" do projeto. CASCADE elimina tabelas,
      // índices, políticas e demais objetos criados dentro do schema.
      if (project.schema_name) {
        await tx.unsafe(`DROP SCHEMA IF EXISTS ${qident(project.schema_name)} CASCADE`);
      }

      await tx`DELETE FROM livre_auth.projects WHERE id = ${id}`;
      return { project, files };
    });

    if (!result) {
      return reply.code(404).send({ error: 'Projeto não encontrado' });
    }

    // Limpa os arquivos do storage sem impedir a exclusão do projeto.
    for (const file of result.files) {
      try {
        await s3.send(
          new DeleteObjectCommand({ Bucket: file.bucket, Key: file.object_key })
        );
      } catch {
        /* objeto já inexistente ou storage indisponível */
      }
    }

    return {
      ok: true,
      deleted: {
        id: result.project.id,
        name: result.project.name,
        schema_name: result.project.schema_name,
      },
    };
  } catch (err: any) {
    if (err?.code === '23503' || err?.code === '2BP01') {
      return reply.code(409).send({
        error: 'Não foi possível excluir o projeto porque existem dependências vinculadas a ele.',
      });
    }
    return reply.code(500).send({ error: err.message || 'Erro ao excluir projeto' });
  }
});

// Listar usuários
app.get('/users', async () => {
  const users = await sql`
    SELECT id, email, name, role, email_confirmed, active, blocked, created_at
    FROM livre_auth.users ORDER BY created_at DESC
  `;
  return { users };
});

// Bloquear usuário
app.patch('/users/:id/block', async (request: any, reply) => {
  const { id } = request.params;
  const [user] = await sql`
    UPDATE livre_auth.users SET blocked = TRUE, blocked_at = NOW()
    WHERE id = ${id} RETURNING id, email, name, blocked
  `;
  if (!user) return reply.code(404).send({ error: 'Usuário não encontrado' });
  return { user };
});

// Desbloquear usuário
app.patch('/users/:id/unblock', async (request: any, reply) => {
  const { id } = request.params;
  const [user] = await sql`
    UPDATE livre_auth.users SET blocked = FALSE, blocked_at = NULL, blocked_reason = NULL
    WHERE id = ${id} RETURNING id, email, name, blocked
  `;
  if (!user) return reply.code(404).send({ error: 'Usuário não encontrado' });
  await sql`UPDATE livre_auth.sessions SET revoked = TRUE WHERE user_id = ${id}`;
  return { user };
});

// Listar permissões
app.get('/project-users', async () => {
  const projectUsers = await sql`
    SELECT pu.*, u.name as user_name, p.name as project_name
    FROM livre_auth.project_users pu
    JOIN livre_auth.users u ON u.id = pu.user_id
    JOIN livre_auth.projects p ON p.id = pu.project_id
    ORDER BY pu.created_at DESC
  `;
  return { projectUsers };
});

// ============================================================
// DATA EXPLORER (introspecção de schema + linhas reais)
// ============================================================
const qident = (id: string) => '"' + String(id).replace(/"/g, '""') + '"';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HIDDEN_COLUMNS = new Set([
  'password_hash',
  'email_confirmed',
  'token_version',
  'refresh_token',
  'refresh_token_hash',
  'email_token',
]);

type ProjectContext = { projectId: string; schema: string };

/** Busca o projeto ativo a partir do header X-Project-Id. */
async function getProjectById(projectId: unknown) {
  const id = Array.isArray(projectId) ? projectId[0] : projectId;
  if (!id || !UUID_RE.test(String(id))) return null;
  const [project] = (await sql`
    SELECT id, name, slug, schema_name
    FROM livre_auth.projects
    WHERE id = ${String(id)}
    LIMIT 1
  `) as any[];
  if (!project || !project.schema_name) return null;
  return project;
}

/**
 * Resolve o projeto da requisição. Sem projeto selecionado, responde 400
 * (os endpoints de dados nunca usam o schema global por engano).
 */
async function requireProject(request: any, reply: any): Promise<ProjectContext | null> {
  const project = await getProjectById(request.headers['x-project-id']);
  if (!project) {
    reply.code(400).send({
      error: 'Nenhum projeto selecionado. Crie ou selecione um projeto.',
    });
    return null;
  }
  return { projectId: project.id, schema: project.schema_name };
}

async function tableExists(schema: string, table: string) {
  const rows = await sql`
    SELECT c.relname AS name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schema} AND c.relname = ${table} AND c.relkind = 'r'
  `;
  return rows.length > 0;
}

async function columnNames(schema: string, table: string) {
  const rows = await sql`
    SELECT a.attname AS name
    FROM pg_attribute a
    WHERE a.attrelid = ${`${qident(schema)}.${qident(table)}`}::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  `;
  return rows.map((r: any) => r.name as string);
}

/** Mesma consulta de `columnNames`, mas usando a transação em curso. */
async function columnNamesTx(tx: any, schema: string, table: string) {
  const rows = await tx`
    SELECT a.attname AS name
    FROM pg_attribute a
    WHERE a.attrelid = ${`${qident(schema)}.${qident(table)}`}::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  `;
  return rows.map((r: any) => r.name as string);
}

/** Colunas com tipo real (usado para validar filtros da API pública). */
async function columnMetadata(schema: string, table: string): Promise<ColumnMeta[]> {
  const rows = (await sql`
    SELECT a.attname AS name,
           format_type(a.atttypid, a.atttypmod) AS data_type,
           a.attnotnull AS not_null
    FROM pg_attribute a
    WHERE a.attrelid = ${`${qident(schema)}.${qident(table)}`}::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  `) as any[];
  return rows.map((r) => ({
    name: r.name as string,
    dataType: r.data_type as string,
    notNull: !!r.not_null,
  }));
}

// ============================================================
// Campos embutidos (Built-in) e preenchimento automático
// ============================================================

/** Nome de data type/tabela reservado para a tabela nativa de usuários. */
const USERS_TABLE = 'users';

function slugifyValue(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Escolhe um campo de texto para gerar o Slug automaticamente. */
function pickSlugSeed(body: Record<string, any>): string {
  const preferred = ['name', 'nome', 'title', 'titulo', 'label', 'email'];
  for (const key of preferred) {
    if (typeof body[key] === 'string' && body[key].trim()) return body[key];
  }
  for (const key of Object.keys(body)) {
    if (
      ['id', 'created_at', 'updated_at', 'creator', 'slug', 'password', 'password_hash'].includes(key)
    ) {
      continue;
    }
    if (typeof body[key] === 'string' && body[key].trim()) return body[key];
  }
  return '';
}

async function uniqueSlug(schema: string, table: string, seed: string): Promise<string> {
  return uniqueSlugWith(sql, schema, table, seed);
}

/**
 * Gera um slug único usando a conexão informada.
 * Dentro de uma transação é preciso usar a mesma conexão (`tx`), caso
 * contrário a consulta veria um estado diferente do que será confirmado.
 */
async function uniqueSlugWith(
  db: any,
  schema: string,
  table: string,
  seed: string
): Promise<string> {
  const base = slugifyValue(seed) || 'item';
  let candidate = base;
  for (let i = 2; i <= 30; i++) {
    const [row] = (await db.unsafe(
      `SELECT 1 FROM ${qident(schema)}.${qident(table)} WHERE slug = $1 LIMIT 1`,
      [candidate]
    )) as any[];
    if (!row) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${randomUUID().slice(0, 8)}`;
}

/**
 * Executa INSERT com retry automático em caso de violação de unicidade no slug.
 * O slug deve já ter sido gerado (em data.slug) — se houver colisão, gera outro.
 */
async function insertWithSlugRetry(
  db: any,
  qualified: string,
  keys: string[],
  values: any[],
  returningCols: string[],
  schema: string,
  table: string,
  data: Record<string, any>
): Promise<any[]> {
  let attempt = 0;
  const maxAttempts = 5;

  while (true) {
    try {
      const rows = await db.unsafe(
        `INSERT INTO ${qualified} (${keys.map(qident).join(', ')})
         VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})
         RETURNING ${returningCols.map(qident).join(', ')}`,
        values
      );
      return rows as any[];
    } catch (err: any) {
      // 23505 = unique_violation. Verifica se é no slug.
      if (err.code === '23505' && /slug/i.test(err.message)) {
        attempt++;
        if (attempt >= maxAttempts) throw err;
        // Gera novo slug e tenta novamente.
        const seed = pickSlugSeed(data);
        if (!seed) throw err;
        data.slug = await uniqueSlugWith(db, schema, table, `${seed}-${attempt}`);
        // Recalcula keys/values (slug pode ter mudado de posição).
        const slugIdx = keys.indexOf('slug');
        if (slugIdx >= 0) values[slugIdx] = data.slug;
        continue;
      }
      throw err;
    }
  }
}

/**
 * Normaliza o corpo de um INSERT:
 * - nunca aceita id/password_hash vindos do cliente;
 * - na tabela `users`, transforma `password` em hash scrypt;
 * - preenche `creator` com o usuário do contexto do token;
 * - gera `slug` automaticamente quando não informado.
 */
async function prepareInsert(
  schema: string,
  table: string,
  body: Record<string, any>,
  cols: string[],
  contextUserId?: string | null,
  db: any = sql
): Promise<{ keys: string[]; values: any[]; error?: string; data?: Record<string, any> }> {
  const data: Record<string, any> = { ...(body || {}) };
  delete data.id;
  delete data.password_hash;

  if (table === USERS_TABLE) {
    const password = typeof data.password === 'string' ? data.password : '';
    delete data.password;
    if (!data.email || !String(data.email).trim()) {
      return { keys: [], values: [], error: 'O campo email é obrigatório' };
    }
    data.email = String(data.email).trim();
    if (password) {
      data.password_hash = hashPassword(password);
    } else {
      return { keys: [], values: [], error: 'O campo password é obrigatório' };
    }
  }

  if (cols.includes('creator') && contextUserId && UUID_RE.test(String(contextUserId))) {
    data.creator = contextUserId;
  } else {
    delete data.creator;
  }

  if (cols.includes('slug') && !String(data.slug || '').trim()) {
    const seed = pickSlugSeed(data);
    if (seed) data.slug = await uniqueSlugWith(db, schema, table, seed);
  }

  const keys = Object.keys(data).filter(
    (k) =>
      (cols.includes(k) || k === 'password_hash') &&
      data[k] !== '' &&
      data[k] !== null &&
      data[k] !== undefined
  );
  return { keys, values: keys.map((k) => data[k]), data };
}

/**
 * Normaliza o corpo de um UPDATE:
 * - id/created_at/creator são imutáveis;
 * - na tabela `users`, `password` vira password_hash (se informado).
 */
function prepareUpdate(
  table: string,
  body: Record<string, any>,
  cols: string[]
): { keys: string[]; values: any[]; error?: string } {
  const data: Record<string, any> = { ...(body || {}) };
  delete data.id;
  delete data.created_at;
  delete data.creator;
  delete data.password_hash;

  if (table === USERS_TABLE) {
    const password = typeof data.password === 'string' ? data.password : '';
    delete data.password;
    if (password) data.password_hash = hashPassword(password);
    if (data.email !== undefined && !String(data.email).trim()) {
      return { keys: [], values: [], error: 'O campo email não pode ficar vazio' };
    }
    if (data.email !== undefined) data.email = String(data.email).trim();
  }

  const keys = Object.keys(data).filter(
    (k) =>
      (cols.includes(k) || k === 'password_hash') &&
      data[k] !== undefined &&
      data[k] !== ''
  );
  return { keys, values: keys.map((k) => data[k]) };
}


// Lista os data types (tabelas) do projeto ativo com contagem real de registros
app.get('/schema', async (request: any) => {
  const project = await getProjectById(request.headers['x-project-id']);
  if (!project) {
    return { tables: [], project: null };
  }
  const schema = project.schema_name as string;

  const tables = (await sql`
    SELECT c.relname AS name,
      (SELECT count(*)::int FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schema} AND c.relkind = 'r'
    ORDER BY c.relname
  `) as any[];

  const result: any[] = [];
  for (const t of tables) {
    let entries = 0;
    try {
      const [count] = await sql.unsafe(
        `SELECT count(*)::int AS count FROM ${qident(schema)}.${qident(t.name)}`
      );
      entries = count.count;
    } catch {
      entries = 0;
    }
    result.push({ name: t.name, columns: t.columns, entries });
  }
  return {
    tables: result,
    project: { id: project.id, name: project.name, slug: project.slug },
  };
});

// Colunas de um data type
app.get('/schema/:table/columns', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const columns = (await sql`
    SELECT a.attname AS name,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
      a.attnotnull AS required,
      pg_get_expr(d.adbin, d.adrelid) AS default_value,
      col_description(a.attrelid, a.attnum) AS comment,
      EXISTS (
        SELECT 1 FROM pg_constraint con
        WHERE con.conrelid = a.attrelid AND con.contype = 'p'
          AND a.attnum = ANY(con.conkey)
      ) AS primary,
      EXISTS (
        SELECT 1 FROM pg_constraint con
        WHERE con.conrelid = a.attrelid AND con.contype = 'u'
          AND a.attnum = ANY(con.conkey)
      ) AS unique,
      (
        SELECT n2.nspname || '.' || c2.relname
        FROM pg_constraint con
        JOIN pg_class c2 ON c2.oid = con.confrelid
        JOIN pg_namespace n2 ON n2.oid = c2.relnamespace
        WHERE con.conrelid = a.attrelid AND con.contype = 'f'
          AND a.attnum = ANY(con.conkey)
        LIMIT 1
      ) AS references
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = ${`${qident(ctx.schema)}.${qident(table)}`}::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  `) as any[];

  // O tipo lógico (ex.: "file") é persistido no comentário da coluna,
  // pois o Postgres armazena arquivos como "text".
  const withLogical = columns.map((c) => {
    const match = /^livre_type:([a-z_]+)$/.exec(String(c.comment || ''));
    return { ...c, logical_type: match ? match[1] : null };
  });

  return { columns: withLogical.filter((c) => !HIDDEN_COLUMNS.has(c.name)) };
});

// Linhas de um data type (com busca e paginação)
app.get('/data/:table', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const limit = Math.min(Math.max(parseInt(request.query.limit || '50', 10) || 50, 1), 200);
  const offset = Math.max(parseInt(request.query.offset || '0', 10) || 0, 0);
  const search = String(request.query.search || '').trim();
  const column = request.query.column ? String(request.query.column) : '';

  const allCols = await columnNames(ctx.schema, table);
  const cols = allCols.filter((n) => !HIDDEN_COLUMNS.has(n));
  if (!cols.length) return { rows: [], total: 0, columns: [], limit, offset };

  const params: any[] = [];
  let where = '';
  if (search) {
    const target = column && cols.includes(column) ? [column] : cols;
    where = 'WHERE ' + target.map((n) => `${qident(n)}::text ILIKE $1`).join(' OR ');
    params.push('%' + search + '%');
  }

  const select = cols.map(qident).join(', ');
  const orderCol = allCols.includes('id') ? qident('id') : qident(cols[0]);

  try {
    const rows = await sql.unsafe(
      `SELECT ${select} FROM ${qident(ctx.schema)}.${qident(table)} ${where} ORDER BY ${orderCol} DESC LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    const [countRow] = await sql.unsafe(
      `SELECT count(*)::int AS count FROM ${qident(ctx.schema)}.${qident(table)} ${where}`,
      params
    );
    return { rows, total: countRow.count, columns: cols, limit, offset };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Inserir registro
app.post('/data/:table', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const body = request.body || {};
  const allCols = await columnNames(ctx.schema, table);
  const cols = allCols.filter((n) => !HIDDEN_COLUMNS.has(n));
  const prepared = await prepareInsert(ctx.schema, table, body, cols);
  if (prepared.error) return reply.code(400).send({ error: prepared.error });
  const keys = prepared.keys;
  if (!keys.length) return reply.code(400).send({ error: 'Nenhum campo válido informado' });

  const values = prepared.values;
  const returningCols = cols;
  const qualified = `${qident(ctx.schema)}.${qident(table)}`;

  try {
    const rows = await insertWithSlugRetry(
      sql,
      qualified,
      keys,
      values,
      returningCols,
      ctx.schema,
      table,
      prepared.data ?? body
    );
    return { row: rows[0] };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Atualizar registro
app.patch('/data/:table/:id', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table, id } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const body = request.body || {};
  const allCols = await columnNames(ctx.schema, table);
  const cols = allCols.filter((n) => !HIDDEN_COLUMNS.has(n) && n !== 'id');
  const prepared = prepareUpdate(table, body, cols);
  if (prepared.error) return reply.code(400).send({ error: prepared.error });
  const keys = prepared.keys;
  if (!keys.length) return reply.code(400).send({ error: 'Nenhum campo válido informado' });

  const sets = keys.map((k, i) => `${qident(k)} = $${i + 1}`);
  if (allCols.includes('updated_at') && !keys.includes('updated_at')) {
    sets.push(`${qident('updated_at')} = NOW()`);
  }
  const values = prepared.values;
  values.push(id);
  const returning = cols.map(qident).join(', ');

  try {
    const [row] = await sql.unsafe(
      `UPDATE ${qident(ctx.schema)}.${qident(table)} SET ${sets.join(', ')} WHERE id::text = $${values.length} RETURNING ${returning}`,
      values
    );
    if (!row) return reply.code(404).send({ error: 'Registro não encontrado' });
    return { row };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Excluir registros
app.delete('/data/:table', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const ids = request.body?.ids;
  if (!Array.isArray(ids) || !ids.length) {
    return reply.code(400).send({ error: 'Nenhum registro selecionado' });
  }

  try {
    const deleted = await sql.unsafe(
      `DELETE FROM ${qident(ctx.schema)}.${qident(table)} WHERE id::text = ANY($1::text[]) RETURNING id`,
      [ids.map(String)]
    );
    return { deleted: deleted.length };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Criar novo data type (tabela)
app.post('/schema', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { name } = request.body || {};
  if (!/^[a-z_][a-z0-9_]*$/i.test(name || '')) {
    return reply.code(400).send({ error: 'Nome do data type inválido' });
  }
  if (String(name).toLowerCase() === USERS_TABLE) {
    return reply.code(409).send({ error: 'O data type User já existe e é nativo do projeto' });
  }
  if (await tableExists(ctx.schema, name)) {
    return reply.code(409).send({ error: 'Já existe um data type com esse nome' });
  }

  try {
    // Toda tabela nasce com os campos embutidos do Bubble.
    await sql.unsafe(`CREATE TABLE ${qident(ctx.schema)}.${qident(name)} (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      created_at timestamptz DEFAULT NOW(),
      updated_at timestamptz DEFAULT NOW(),
      creator uuid REFERENCES ${qident(ctx.schema)}.${qident(USERS_TABLE)}(id) ON DELETE SET NULL,
      slug text
    )`);
    return { ok: true, name };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Resetar o schema do projeto: remove TODAS as tabelas, dados, views, funções
// e tipos, recriando apenas a estrutura nativa (tabela `users`).
app.post('/schema/reset', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;

  if (!(await confirmAdminPassword(request, request.body?.password))) {
    return reply.code(403).send({ error: 'Senha do administrador incorreta.' });
  }

  try {
    await resetProjectSchema(ctx.schema, ctx.projectId);
    return { ok: true, schema: ctx.schema };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message || 'Erro ao resetar schema' });
  }
});

// Excluir um data type (tabela) do projeto
app.delete('/schema/:table', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;

  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Data type não encontrado' });
  }
  if (table === USERS_TABLE) {
    return reply
      .code(400)
      .send({ error: 'O data type User é nativo do projeto e não pode ser excluído' });
  }

  // Não excluir tabelas que são referenciadas por outras (evita perda de dados).
  const dependents = (await sql`
    SELECT src.relname AS source_table
    FROM pg_constraint c
    JOIN pg_class src ON src.oid = c.conrelid
    JOIN pg_namespace sn ON sn.oid = src.relnamespace
    JOIN pg_class tgt ON tgt.oid = c.confrelid
    JOIN pg_namespace tn ON tn.oid = tgt.relnamespace
    WHERE c.contype = 'f'
      AND tn.nspname = ${ctx.schema}
      AND tgt.relname = ${table}
      AND src.relname <> ${table}
  `) as any[];

  if (dependents.length) {
    const names = [...new Set(dependents.map((d) => d.source_table))].join(', ');
    return reply.code(409).send({
      error: `Este data type é referenciado por: ${names}. Remova os campos de referência antes de excluí-lo.`,
    });
  }

  try {
    await sql.unsafe(`DROP TABLE ${qident(ctx.schema)}.${qident(table)}`);

    // Limpa metadados vinculados ao data type neste projeto.
    await sql`
      DELETE FROM livre_auth.rls_rules
      WHERE project_id = ${ctx.projectId} AND table_name = ${table}
    `;
    await sql`
      DELETE FROM livre_auth.project_api_exposed_tables
      WHERE project_id = ${ctx.projectId} AND table_name = ${table}
    `;

    return { ok: true, deleted: table };
  } catch (err: any) {
    if (err?.code === '2BP01') {
      return reply.code(409).send({
        error:
          'Este data type é usado por outro objeto (view, chave estrangeira, etc.). Remova a dependência antes.',
      });
    }
    return reply.code(400).send({ error: err.message });
  }
});

// Adicionar campo (coluna) a um data type
app.post('/schema/:table/columns', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const { name, type, required, unique, references } = request.body || {};
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name || '')) {
    return reply.code(400).send({ error: 'Nome de campo inválido' });
  }
  const reserved = table === USERS_TABLE ? USER_BUILTIN_FIELDS : BUILTIN_FIELDS;
  if (reserved.has(String(name))) {
    return reply
      .code(409)
      .send({ error: 'Este nome é reservado para um campo embutido (Built-in field)' });
  }

  // Se o usuário escolheu referenciar outra tabela (ex.: campo do tipo "User")
  const refTable = typeof references === 'string' && references.trim()
    ? references.trim()
    : null;

  if (refTable) {
    // Valida se a tabela referenciada existe no schema do projeto
    if (!(await tableExists(ctx.schema, refTable))) {
      return reply.code(400).send({ error: `Tabela "${refTable}" não encontrada` });
    }
    if (refTable === table) {
      return reply.code(400).send({ error: 'Uma tabela não pode referenciar a si mesma' });
    }

    try {
      // Cria coluna UUID com FK para a tabela referenciada
      const ddl = `ALTER TABLE ${qident(ctx.schema)}.${qident(table)}
        ADD COLUMN ${qident(name)} uuid
        REFERENCES ${qident(ctx.schema)}.${qident(refTable)}(id) ON DELETE SET NULL`;
      await sql.unsafe(ddl);

      // Índice para performance em joins
      await sql.unsafe(
        `CREATE INDEX IF NOT EXISTS "${table}_${name}_idx"
         ON ${qident(ctx.schema)}.${qident(table)}(${qident(name)})`
      );

      // Comentário: guarda o tipo lógico como o nome da tabela referenciada
      await sql.unsafe(
        `COMMENT ON COLUMN ${qident(ctx.schema)}.${qident(table)}.${qident(name)}
         IS 'livre_type:${refTable}'`
      ).catch(() => {});

      return { ok: true, references: refTable };
    } catch (err: any) {
      return reply.code(400).send({ error: err.message });
    }
  }

  const typeMap: Record<string, string> = {
    text: 'text',
    number: 'numeric',
    boolean: 'boolean',
    date: 'timestamptz',
    timestamp: 'timestamptz',
    json: 'jsonb',
    uuid: 'uuid',
    file: 'text',
  };
  const pgType = typeMap[String(type || '').toLowerCase()];
  if (!pgType) return reply.code(400).send({ error: 'Tipo de campo inválido' });

  let ddl = `ALTER TABLE ${qident(ctx.schema)}.${qident(table)} ADD COLUMN ${qident(name)} ${pgType}`;
  if (required) ddl += ' NOT NULL';
  if (unique) ddl += ' UNIQUE';

  const logical = String(type || '').toLowerCase();

  try {
    await sql.unsafe(ddl);
    // Persiste o tipo lógico (ex.: "file") no comentário da coluna,
    // pois o Postgres armazena arquivos como "text".
    try {
      await sql.unsafe(
        `COMMENT ON COLUMN ${qident(ctx.schema)}.${qident(table)}.${qident(name)} IS 'livre_type:${logical}'`
      );
    } catch {
      /* comentário é opcional */
    }
    return { ok: true };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Atualiza o tipo lógico de um campo existente (ex.: marcar um "text" como "file")
app.patch('/schema/:table/columns/:column', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table, column } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const cols = await columnNames(ctx.schema, table);
  if (!cols.includes(column)) {
    return reply.code(404).send({ error: 'Campo não encontrado' });
  }

  const reserved = table === USERS_TABLE ? USER_BUILTIN_FIELDS : BUILTIN_FIELDS;
  if (reserved.has(column)) {
    return reply
      .code(400)
      .send({ error: 'Campos embutidos (Built-in) não podem ter o tipo alterado' });
  }

  const logical = String(request.body?.logical_type || '').toLowerCase();
  const allowed = ['text', 'number', 'boolean', 'date', 'timestamp', 'json', 'uuid', 'file'];
  if (!allowed.includes(logical)) {
    return reply.code(400).send({ error: 'Tipo lógico inválido' });
  }

  try {
    await sql.unsafe(
      `COMMENT ON COLUMN ${qident(ctx.schema)}.${qident(table)}.${qident(column)} IS 'livre_type:${logical}'`
    );
    return { ok: true, logical_type: logical };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Remover campo (coluna) de um data type
app.delete('/schema/:table/columns/:column', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table, column } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }

  const cols = await columnNames(ctx.schema, table);
  if (!cols.includes(column)) {
    return reply.code(404).send({ error: 'Campo não encontrado' });
  }

  const reserved = table === USERS_TABLE ? USER_BUILTIN_FIELDS : BUILTIN_FIELDS;
  if (reserved.has(column)) {
    return reply
      .code(400)
      .send({ error: 'Campos embutidos (Built-in) não podem ser removidos' });
  }

  // Não permitir remover a chave primária (nem a coluna "id").
  const [info] = (await sql`
    SELECT a.attname AS name,
      EXISTS (
        SELECT 1 FROM pg_constraint con
        WHERE con.conrelid = a.attrelid AND con.contype = 'p'
          AND a.attnum = ANY(con.conkey)
      ) AS primary
    FROM pg_attribute a
    WHERE a.attrelid = ${`${qident(ctx.schema)}.${qident(table)}`}::regclass
      AND a.attname = ${column}
      AND a.attnum > 0 AND NOT a.attisdropped
  `) as any[];

  if (!info) return reply.code(404).send({ error: 'Campo não encontrado' });
  if (info.primary || column === 'id') {
    return reply.code(400).send({ error: 'Não é possível remover a chave primária' });
  }

  try {
    // Sem CASCADE: se houver dependências (views, FKs), o Postgres recusa
    // e devolvemos a mensagem, evitando apagar objetos por engano.
    await sql.unsafe(
      `ALTER TABLE ${qident(ctx.schema)}.${qident(table)} DROP COLUMN ${qident(column)}`
    );
    return { ok: true };
  } catch (err: any) {
    if (err?.code === '2BP01') {
      return reply.code(409).send({
        error:
          'Este campo é usado por outro objeto (view, chave estrangeira, etc.). Remova a dependência antes.',
      });
    }
    return reply.code(400).send({ error: err.message });
  }
});

// ============================================================
// OPTION SETS (por projeto)
// ============================================================
async function optionSetOwned(projectId: string, id: string) {
  const [row] = (await sql`
    SELECT 1 FROM livre_auth.option_sets
    WHERE id = ${id} AND project_id = ${projectId} LIMIT 1
  `) as any[];
  return !!row;
}

app.get('/option-sets', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;

  const sets = (await sql`
    SELECT id, name, label, description, created_at, updated_at
    FROM livre_auth.option_sets
    WHERE project_id = ${ctx.projectId}
    ORDER BY name
  `) as any[];

  const options = (await sql`
    SELECT o.id, o.option_set_id, o.display, o.sort_order, o.metadata
    FROM livre_auth.option_set_options o
    JOIN livre_auth.option_sets s ON s.id = o.option_set_id
    WHERE s.project_id = ${ctx.projectId}
    ORDER BY o.sort_order, o.created_at
  `) as any[];

  const bySet = new Map<string, any[]>();
  for (const option of options) {
    const list = bySet.get(option.option_set_id) || [];
    list.push(option);
    bySet.set(option.option_set_id, list);
  }

  return {
    optionSets: sets.map((set) => ({ ...set, options: bySet.get(set.id) || [] })),
  };
});

app.post('/option-sets', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const name = String(request.body?.name || '').trim();
  const label = request.body?.label ? String(request.body.label).trim() : null;

  if (!name || name.length > 120) {
    return reply.code(400).send({ error: 'Nome do option set inválido' });
  }

  try {
    const [optionSet] = await sql`
      INSERT INTO livre_auth.option_sets (project_id, name, label)
      VALUES (${ctx.projectId}, ${name}, ${label})
      RETURNING id, name, label, description, created_at, updated_at
    `;
    return { optionSet: { ...optionSet, options: [] } };
  } catch (err: any) {
    if (err?.code === '23505') {
      return reply.code(409).send({ error: 'Já existe um option set com esse nome' });
    }
    return reply.code(400).send({ error: err.message });
  }
});

app.patch('/option-sets/:id', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { id } = request.params;
  const body = request.body || {};
  const sets: string[] = [];
  const values: any[] = [];

  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 120) {
      return reply.code(400).send({ error: 'Nome do option set inválido' });
    }
    values.push(name);
    sets.push(`name = $${values.length}`);
  }
  if (body.label !== undefined) {
    values.push(body.label === null ? null : String(body.label));
    sets.push(`label = $${values.length}`);
  }
  if (body.description !== undefined) {
    values.push(body.description === null ? null : String(body.description));
    sets.push(`description = $${values.length}`);
  }
  if (!sets.length) {
    return reply.code(400).send({ error: 'Nenhum campo válido informado' });
  }

  values.push(id, ctx.projectId);
  try {
    const [optionSet] = await sql.unsafe(
      `UPDATE livre_auth.option_sets
         SET ${sets.join(', ')}, updated_at = NOW()
       WHERE id = $${values.length - 1} AND project_id = $${values.length}
       RETURNING id, name, label, description, created_at, updated_at`,
      values
    );
    if (!optionSet) return reply.code(404).send({ error: 'Option set não encontrado' });
    return { optionSet };
  } catch (err: any) {
    if (err?.code === '23505') {
      return reply.code(409).send({ error: 'Já existe um option set com esse nome' });
    }
    return reply.code(400).send({ error: err.message });
  }
});

app.delete('/option-sets/:id', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const [row] = await sql`
    DELETE FROM livre_auth.option_sets
    WHERE id = ${request.params.id} AND project_id = ${ctx.projectId}
    RETURNING id
  `;
  if (!row) return reply.code(404).send({ error: 'Option set não encontrado' });
  return { ok: true };
});

app.post('/option-sets/:id/options', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { id } = request.params;
  const display = String(request.body?.display || '').trim();
  const metadata = request.body?.metadata ?? {};

  if (!display) {
    return reply.code(400).send({ error: 'O texto da opção é obrigatório' });
  }

  try {
    const [option] = await sql`
      INSERT INTO livre_auth.option_set_options (option_set_id, display, sort_order, metadata)
      SELECT
        ${id}::uuid,
        ${display},
        COALESCE((
          SELECT MAX(sort_order) + 1
          FROM livre_auth.option_set_options
          WHERE option_set_id = ${id}::uuid
        ), 0),
        ${JSON.stringify(metadata)}::jsonb
      WHERE EXISTS (
        SELECT 1 FROM livre_auth.option_sets
        WHERE id = ${id}::uuid AND project_id = ${ctx.projectId}
      )
      RETURNING id, option_set_id, display, sort_order, metadata
    `;
    if (!option) return reply.code(404).send({ error: 'Option set não encontrado' });
    return { option };
  } catch (err: any) {
    if (err?.code === '23505') {
      return reply.code(409).send({ error: 'Já existe uma opção com esse texto' });
    }
    return reply.code(400).send({ error: err.message });
  }
});

app.patch('/option-sets/:id/options/:optionId', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { id, optionId } = request.params;
  if (!(await optionSetOwned(ctx.projectId, id))) {
    return reply.code(404).send({ error: 'Option set não encontrado' });
  }
  const body = request.body || {};
  const sets: string[] = [];
  const values: any[] = [];

  if (body.display !== undefined) {
    const display = String(body.display).trim();
    if (!display) return reply.code(400).send({ error: 'O texto da opção é obrigatório' });
    values.push(display);
    sets.push(`display = $${values.length}`);
  }
  if (body.metadata !== undefined) {
    values.push(JSON.stringify(body.metadata));
    sets.push(`metadata = $${values.length}::jsonb`);
  }
  if (!sets.length) {
    return reply.code(400).send({ error: 'Nenhum campo válido informado' });
  }

  values.push(optionId, id);
  try {
    const [option] = await sql.unsafe(
      `UPDATE livre_auth.option_set_options
         SET ${sets.join(', ')}
       WHERE id = $${values.length - 1} AND option_set_id = $${values.length}
       RETURNING id, option_set_id, display, sort_order, metadata`,
      values
    );
    if (!option) return reply.code(404).send({ error: 'Opção não encontrada' });
    return { option };
  } catch (err: any) {
    if (err?.code === '23505') {
      return reply.code(409).send({ error: 'Já existe uma opção com esse texto' });
    }
    return reply.code(400).send({ error: err.message });
  }
});

app.delete('/option-sets/:id/options/:optionId', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { id, optionId } = request.params;
  if (!(await optionSetOwned(ctx.projectId, id))) {
    return reply.code(404).send({ error: 'Option set não encontrado' });
  }
  const [row] = await sql`
    DELETE FROM livre_auth.option_set_options
    WHERE id = ${optionId} AND option_set_id = ${id}
    RETURNING id
  `;
  if (!row) return reply.code(404).send({ error: 'Opção não encontrada' });
  return { ok: true };
});

// ============================================================
// SQL MIGRATIONS (arquivos .sql executados no schema do projeto)
// ============================================================

// Histórico de migrations do projeto ativo.
app.get('/migrations', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  return { migrations: await listMigrations(ctx.projectId) };
});

// Exporta o schema do projeto como um arquivo .sql (DDL PostgreSQL).
// Precisa vir antes de /migrations/:id para não ser interpretado como um ID.
app.get('/migrations/export', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  try {
    return await exportProjectSchema(ctx);
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// Detalhe (inclui o SQL original, para visualizar/baixar).
app.get('/migrations/:id', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  if (!UUID_RE.test(String(request.params.id))) {
    return reply.code(400).send({ error: 'ID inválido' });
  }
  const migration = await getMigration(ctx.projectId, request.params.id);
  if (!migration) return reply.code(404).send({ error: 'Migration não encontrada' });
  return { migration };
});

// Executa um arquivo SQL (enviado pelo painel como texto).
app.post('/migrations', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { filename, sql: sqlText, force } = request.body || {};

  try {
    const migration = await executeSqlMigration(ctx, filename, sqlText, {
      force: force === true,
    });
    return { migration };
  } catch (err: any) {
    return reply.code(400).send({
      error: err.message,
      migrationId: err.migrationId,
      statements: err.statements,
      durationMs: err.durationMs,
    });
  }
});

// Reexecuta o SQL de uma migration que falhou.
app.post('/migrations/:id/retry', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  if (!UUID_RE.test(String(request.params.id))) {
    return reply.code(400).send({ error: 'ID inválido' });
  }
  const migration = await getMigration(ctx.projectId, request.params.id);
  if (!migration) return reply.code(404).send({ error: 'Migration não encontrada' });
  if (migration.status === 'success') {
    return reply.code(409).send({ error: 'Esta migration já foi aplicada com sucesso.' });
  }

  try {
    const applied = await executeSqlMigration(
      ctx,
      migration.filename,
      migration.sql_text,
      { force: true }
    );
    return { migration: applied };
  } catch (err: any) {
    return reply.code(400).send({
      error: err.message,
      migrationId: err.migrationId,
      statements: err.statements,
      durationMs: err.durationMs,
    });
  }
});

// Remove apenas o registro do histórico (não desfaz o SQL aplicado).
app.delete('/migrations/:id', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  if (!UUID_RE.test(String(request.params.id))) {
    return reply.code(400).send({ error: 'ID inválido' });
  }
  const removed = await deleteMigration(ctx.projectId, request.params.id);
  if (!removed) return reply.code(404).send({ error: 'Migration não encontrada' });
  return { ok: true };
});

// ============================================================
// FILE MANAGER (MinIO + metadados no Postgres)
// ============================================================

app.get('/files', async (request: any, reply: any) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const limit = Math.min(Math.max(parseInt(request.query.limit || '50', 10) || 50, 1), 200);
  const offset = Math.max(parseInt(request.query.offset || '0', 10) || 0, 0);
  const search = String(request.query.search || '').trim();
  const exact = String(request.query.exact || '') === 'true';
  const type = String(request.query.type || 'all');
  const privateOnly =
    String(request.query.private || '') === 'true' ||
    String(request.query.onlyPrivate || '') === 'true';

  const params: any[] = [ctx.projectId];
  const where: string[] = ['project_id = $1'];

  if (search) {
    params.push(exact ? search : '%' + search + '%');
    where.push(`file_name ${exact ? '=' : 'ILIKE'} $${params.length}`);
  }

  if (type === 'image') where.push(`mime_type LIKE 'image/%'`);
  else if (type === 'pdf') where.push(`mime_type = 'application/pdf'`);
  else if (type === 'text') where.push(`(mime_type LIKE 'text/%' OR mime_type = 'application/json')`);
  else if (type && type !== 'all') {
    params.push('%' + type + '%');
    where.push(`mime_type ILIKE $${params.length}`);
  }

  if (privateOnly) where.push(`is_private = TRUE`);

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  try {
    const files = await sql.unsafe(
      `SELECT id, file_name, mime_type, size_bytes, status, is_private,
              attached_table, attached_id, uploaded_by, created_at
         FROM livre_auth.files
         ${whereSql}
         ORDER BY created_at DESC
         LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    const [count] = await sql.unsafe(
      `SELECT count(*)::int AS count FROM livre_auth.files ${whereSql}`,
      params
    );
    return { files, total: count.count, limit, offset };
  } catch (err: any) {
    return { files: [], total: 0, limit, offset, error: err.message };
  }
});

app.post('/files', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  let data: any;
  try {
    data = await request.file();
  } catch (err: any) {
    return reply.code(400).send({ error: err.message || 'Upload inválido' });
  }
  if (!data) return reply.code(400).send({ error: 'Arquivo não enviado' });

  if (!isAllowedMime(data.mimetype)) {
    return reply.code(415).send({
      error: `Tipo de arquivo não permitido (${data.mimetype || 'desconhecido'})`,
    });
  }

  let buffer: Buffer;
  try {
    buffer = await data.toBuffer();
  } catch {
    return reply.code(413).send({
      error: `Arquivo excede o limite de ${MAX_UPLOAD_MB}MB`,
    });
  }
  if (data.file?.truncated) {
    return reply.code(413).send({
      error: `Arquivo excede o limite de ${MAX_UPLOAD_MB}MB`,
    });
  }

  const original = String(data.filename || 'arquivo');
  const safe = original
    .replace(/[^\w.\-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(-120) || 'arquivo';
  const now = new Date();
  const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}-${safe}`;

  const field = (name: string) => {
    const value = data.fields?.[name];
    if (!value) return null;
    return Array.isArray(value) ? value[0]?.value ?? null : (value as any).value ?? null;
  };

  const isPrivate = String(field('is_private') || 'true') !== 'false';
  const attachedTable = field('attached_table');
  const attachedIdRaw = field('attached_id');
  const attachedId = attachedIdRaw && UUID_RE.test(attachedIdRaw) ? attachedIdRaw : null;
  const uploadedByRaw = (request as any).user?.sub;
  const uploadedBy = uploadedByRaw && UUID_RE.test(uploadedByRaw) ? uploadedByRaw : null;

  try {
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: key,
        Body: buffer,
        ContentType: data.mimetype,
        ContentLength: buffer.length,
      })
    );
  } catch (err: any) {
    return reply.code(502).send({ error: `Falha ao gravar no storage: ${err.message}` });
  }

  try {
    const [file] = await sql`
      INSERT INTO livre_auth.files (
        project_id, bucket, object_key, file_name, mime_type, size_bytes,
        status, is_private, uploaded_by, attached_table, attached_id
      ) VALUES (
        ${ctx.projectId}, ${BUCKET}, ${key}, ${original}, ${data.mimetype}, ${buffer.length},
        'ready', ${isPrivate}, ${uploadedBy}::uuid, ${attachedTable}, ${attachedId}::uuid
      )
      RETURNING id, file_name, mime_type, size_bytes, status, is_private,
                attached_table, attached_id, uploaded_by, created_at
    `;
    return { file };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

app.get('/files/:id/download', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const [file] = await sql`
    SELECT id, bucket, object_key, file_name, mime_type
    FROM livre_auth.files
    WHERE id = ${request.params.id} AND project_id = ${ctx.projectId}
  `;
  if (!file) return reply.code(404).send({ error: 'Arquivo não encontrado' });

  try {
    const object = await s3.send(
      new GetObjectCommand({ Bucket: file.bucket, Key: file.object_key })
    );
    reply.header('Content-Type', file.mime_type || 'application/octet-stream');
    reply.header(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.file_name)}`
    );
    return reply.send(object.Body as any);
  } catch (err: any) {
    return reply.code(502).send({ error: `Falha ao ler do storage: ${err.message}` });
  }
});

// Link público de arquivo (UUID não adivinhável).
// Usado pelo botão "Copiar link" do File manager e para exibir imagens
// diretamente em <img src="...">.
app.get('/public/files/:id', async (request: any, reply) => {
  const [file] = (await sql`
    SELECT bucket, object_key, file_name, mime_type
    FROM livre_auth.files
    WHERE id::text = ${request.params.id}
      AND status = 'ready'
      AND is_private = false
    LIMIT 1
  `) as any[];
  if (!file) return reply.code(404).send({ error: 'Arquivo não encontrado' });

  try {
    const object = await s3.send(
      new GetObjectCommand({ Bucket: file.bucket, Key: file.object_key })
    );
    reply.header('Content-Type', file.mime_type || 'application/octet-stream');
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(file.file_name)}`
    );
    return reply.send(object.Body as any);
  } catch (err: any) {
    return reply.code(502).send({ error: `Falha ao ler do storage: ${err.message}` });
  }
});

app.delete('/files', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const ids = request.body?.ids;
  if (!Array.isArray(ids) || !ids.length) {
    return reply.code(400).send({ error: 'Nenhum arquivo selecionado' });
  }

  const idList = ids.map(String);
  const rows = (await sql.unsafe(
    `SELECT id, bucket, object_key FROM livre_auth.files
     WHERE id::text = ANY($1::text[]) AND project_id = $2`,
    [idList, ctx.projectId]
  )) as any[];

  for (const row of rows) {
    try {
      await s3.send(
        new DeleteObjectCommand({ Bucket: row.bucket, Key: row.object_key })
      );
    } catch {
      /* Metadados são removidos mesmo se o objeto já não existir. */
    }
  }

  const removed = await sql.unsafe(
    `DELETE FROM livre_auth.files
     WHERE id::text = ANY($1::text[]) AND project_id = $2 RETURNING id`,
    [idList, ctx.projectId]
  );
  return { deleted: removed.length };
});

// Alternar visibilidade pública/privada de um arquivo
app.patch('/files/:id/visibility', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { id } = request.params;
  if (!id || !UUID_RE.test(id)) {
    return reply.code(400).send({ error: 'ID de arquivo inválido' });
  }

  const [current] = await sql`
    SELECT id, is_private FROM livre_auth.files
    WHERE id = ${id} AND project_id = ${ctx.projectId}
  `;
  if (!current) return reply.code(404).send({ error: 'Arquivo não encontrado' });

  const newValue = !current.is_private;
  const [file] = await sql`
    UPDATE livre_auth.files
    SET is_private = ${newValue}
    WHERE id = ${id} AND project_id = ${ctx.projectId}
    RETURNING id, file_name, is_private
  `;
  return { file };
});

// ============================================================
// API PÚBLICA (Data API + tokens)
// ============================================================
const hashApiToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

async function getApiSettings(projectId: string) {
  await sql`
    INSERT INTO livre_auth.project_api_settings (project_id)
    VALUES (${projectId})
    ON CONFLICT (project_id) DO NOTHING
  `;
  const [settings] = (await sql`
    SELECT * FROM livre_auth.project_api_settings WHERE project_id = ${projectId}
  `) as any[];
  return settings;
}

async function isTableExposed(projectId: string, table: string) {
  const [row] = (await sql`
    SELECT 1 FROM livre_auth.project_api_exposed_tables
    WHERE project_id = ${projectId} AND table_name = ${table}
  `) as any[];
  return !!row;
}

async function authenticateApiToken(request: any) {
  const raw = request.headers['x-api-key'] || request.headers.authorization;
  let token = '';
  if (typeof raw === 'string') {
    token = raw.startsWith('Bearer ') ? raw.slice(7) : raw;
  }
  if (!token) return null;

  const [row] = (await sql`
    SELECT t.id, t.project_id, t.context_user_id, t.context_tenant_id, p.schema_name
    FROM livre_auth.api_tokens t
    JOIN livre_auth.projects p ON p.id = t.project_id
    WHERE t.token_hash = ${hashApiToken(token)} AND t.revoked = FALSE
      AND t.project_id IS NOT NULL AND p.schema_name IS NOT NULL
    LIMIT 1
  `) as any[];
  if (!row) return null;

  await sql`UPDATE livre_auth.api_tokens SET last_used_at = NOW() WHERE id = ${row.id}`;
  return row;
}

async function requireApiToken(request: any, reply: any, requiredScope?: string) {
  const row = await authenticateApiToken(request);
  if (!row) {
    reply.code(401).send({ error: 'API token inválido ou ausente' });
    return null;
  }
  if (requiredScope && !hasTokenScope(row.permissions, requiredScope)) {
    return reply.code(403).send({
      error: `Token sem permissão para executar esta operação (escopo exigido: ${requiredScope})`,
    });
  }
  return row;
}

// ---- RLS: geração de políticas a partir das regras ----
const RLS_OPERATORS = new Set([
  '=', '!=', '>', '<', '>=', '<=', 'contains', 'is_null', 'is_not_null',
]);

function rlsCondition(rule: { field: string; operator: string; value: string | null }): string {
  const f = `${qident(rule.field)}::text`;
  const op = rule.operator;
  const v = rule.value ?? '';

  if (op === 'is_null') return `${qident(rule.field)} IS NULL`;
  if (op === 'is_not_null') return `${qident(rule.field)} IS NOT NULL`;

  // Valores dinâmicos ligados ao contexto do token
  if (v === '{{current_user}}') {
    const ctx = `current_setting('app.current_user_id', true)`;
    if (op === '!=') return `${f} <> ${ctx}`;
    return `${f} = ${ctx}`;
  }
  if (v === '{{current_tenant}}') {
    const ctx = `current_setting('app.current_tenant_id', true)`;
    if (op === '!=') return `${f} <> ${ctx}`;
    return `${f} = ${ctx}`;
  }

  const safe = v.replace(/'/g, "''");
  switch (op) {
    case '=': return `${f} = '${safe}'`;
    case '!=': return `${f} <> '${safe}'`;
    case '>': return `${qident(rule.field)} > '${safe}'`;
    case '<': return `${qident(rule.field)} < '${safe}'`;
    case '>=': return `${qident(rule.field)} >= '${safe}'`;
    case '<=': return `${qident(rule.field)} <= '${safe}'`;
    case 'contains': return `${f} ILIKE '%${safe}%'`;
    default: return 'TRUE';
  }
}

async function grantTableToAuthenticated(schema: string, table: string) {
  await sql.unsafe(`GRANT USAGE ON SCHEMA ${qident(schema)} TO authenticated`);
  await sql.unsafe(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ${qident(schema)}.${qident(table)} TO authenticated`
  );
}

// Aplica as regras de uma tabela como politicas RLS reais.
async function applyRlsPolicies(ctx: ProjectContext, table: string) {
  // Remove politicas antigas da tabela
  const policies = (await sql`
    SELECT policyname FROM pg_policies
    WHERE schemaname = ${ctx.schema} AND tablename = ${table}
  `) as any[];
  for (const p of policies) {
    await sql.unsafe(
      `DROP POLICY IF EXISTS ${qident(p.policyname)} ON ${qident(ctx.schema)}.${qident(table)}`
    );
  }

  const rules = (await sql`
    SELECT field, operator, value FROM livre_auth.rls_rules
    WHERE project_id = ${ctx.projectId} AND table_name = ${table}
    ORDER BY created_at
  `) as any[];

  if (!rules.length) {
    // Sem regras = publicamente visivel (RLS desligado)
    await sql.unsafe(
      `ALTER TABLE ${qident(ctx.schema)}.${qident(table)} DISABLE ROW LEVEL SECURITY`
    );
    await grantTableToAuthenticated(ctx.schema, table);
    return { rls_enabled: false, rules: 0 };
  }

  const cond = rules.map(rlsCondition).join(' AND ');
  await grantTableToAuthenticated(ctx.schema, table);
  await sql.unsafe(`ALTER TABLE ${qident(ctx.schema)}.${qident(table)} ENABLE ROW LEVEL SECURITY`);
  await sql.unsafe(
    `CREATE POLICY livre_rls ON ${qident(ctx.schema)}.${qident(table)}
       FOR ALL TO authenticated USING (${cond}) WITH CHECK (${cond})`
  );
  return { rls_enabled: true, rules: rules.length };
}

// Executa uma query com o contexto do token e o role 'authenticated'
// (nao-superusuario), para que o RLS seja realmente aplicado.
async function withRlsContext(
  tokenRow: { context_user_id?: string | null; context_tenant_id?: string | null },
  fn: (tx: any) => Promise<any>
): Promise<any> {
  const result = await sql.begin(async (tx: any) => {
    await tx`SET LOCAL ROLE authenticated`;
    if (tokenRow.context_user_id) {
      await tx`SELECT set_config('app.current_user_id', ${tokenRow.context_user_id}, true)`;
    }
    if (tokenRow.context_tenant_id) {
      await tx`SELECT set_config('app.current_tenant_id', ${tokenRow.context_tenant_id}, true)`;
    }
    return fn(tx);
  });
  return result;
}

async function requirePublicTable(
  tokenRow: { project_id: string; schema_name: string },
  table: string,
  reply: any
): Promise<boolean> {
  const settings = await getApiSettings(tokenRow.project_id);
  if (!settings?.data_api_enabled) {
    reply.code(403).send({ error: 'Data API desabilitada' });
    return false;
  }
  if (!(await tableExists(tokenRow.schema_name, table))) {
    reply.code(404).send({ error: 'Tabela não encontrada' });
    return false;
  }
  if (!(await isTableExposed(tokenRow.project_id, table))) {
    reply.code(403).send({ error: 'Tabela não exposta na API' });
    return false;
  }
  return true;
}

// ---- Configurações (admin) ----
app.get('/api-settings', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const settings = await getApiSettings(ctx.projectId);
  const exposed = (await sql`
    SELECT table_name FROM livre_auth.project_api_exposed_tables
    WHERE project_id = ${ctx.projectId} ORDER BY table_name
  `) as any[];
  const tokens = (await sql`
    SELECT id, name, token_prefix, created_at, last_used_at, revoked,
           context_user_id, context_tenant_id, permissions
    FROM livre_auth.api_tokens
    WHERE project_id = ${ctx.projectId}
    ORDER BY created_at DESC
  `) as any[];
  return {
    settings,
    exposedTables: exposed.map((e) => e.table_name),
    tokens,
  };
});

app.patch('/api-settings', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  await getApiSettings(ctx.projectId); // garante a linha do projeto
  const body = request.body || {};
  const allowed = [
    'data_api_enabled',
    'workflow_api_enabled',
    'workflow_root_url',
    'use_display_instead_of_id',
    'hide_swagger',
  ];
  const sets: string[] = [];
  const values: any[] = [];
  for (const key of allowed) {
    if (body[key] !== undefined) {
      values.push(body[key]);
      sets.push(`${key} = $${values.length}`);
    }
  }
  if (!sets.length) return reply.code(400).send({ error: 'Nada para atualizar' });

  values.push(ctx.projectId);
  const [settings] = (await sql.unsafe(
    `UPDATE livre_auth.project_api_settings
     SET ${sets.join(', ')}, updated_at = NOW()
     WHERE project_id = $${values.length} RETURNING *`,
    values
  )) as any[];
  return { settings };
});

app.put('/api-settings/tables', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const requested = Array.isArray(request.body?.tables) ? request.body.tables : [];
  const valid: string[] = [];
  for (const t of requested) {
    if (typeof t === 'string' && (await tableExists(ctx.schema, t))) valid.push(t);
  }

  await sql`DELETE FROM livre_auth.project_api_exposed_tables
            WHERE project_id = ${ctx.projectId}`;
  for (const t of valid) {
    await sql`
      INSERT INTO livre_auth.project_api_exposed_tables (project_id, table_name)
      VALUES (${ctx.projectId}, ${t}) ON CONFLICT DO NOTHING
    `;
    // Garante permissao ao role da API e aplica as regras RLS existentes.
    await applyRlsPolicies(ctx, t);
  }
  return { exposedTables: valid };
});

// ---- Allowlist de RPC (administração da função) ----
app.get('/rpc-functions', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;

  const allowed = (await sql`
    SELECT function_name, created_at FROM livre_auth.project_rpc_allowed
    WHERE project_id = ${ctx.projectId} ORDER BY function_name
  `) as any[];

  // Funções disponíveis no schema do projeto (para Allowlist no painel).
  const functions = await listProjectFunctions(ctx.schema);

  return {
    allowed: allowed.map((a) => a.function_name),
    functions: functions.map((f) => ({
      ...f,
      allowed: allowed.some((a) => a.function_name === f.name),
    })),
  };
});

app.post('/rpc-functions/:name', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const name = String(request.params.name || '').trim();
  if (!isValidFunctionName(name)) {
    return reply.code(400).send({ error: 'Nome de função inválido' });
  }
  try {
    await setRpcAllowed(ctx.projectId, ctx.schema, name, true);
    await sql`
      INSERT INTO livre_auth.project_rpc_allowed (project_id, function_name)
      VALUES (${ctx.projectId}, ${name})
      ON CONFLICT (project_id, function_name) DO NOTHING
    `;
    return { ok: true, function: name, allowed: true };
  } catch (err: any) {
    if (err instanceof RpcError) return reply.code(err.statusCode).send({ error: err.message });
    return reply.code(400).send({ error: err.message });
  }
});

app.delete('/rpc-functions/:name', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const name = String(request.params.name || '').trim();
  await sql`
    DELETE FROM livre_auth.project_rpc_allowed
    WHERE project_id = ${ctx.projectId} AND function_name = ${name}
  `;
  return { ok: true, function: name, allowed: false };
});

// ---- RLS (privacidade por linha) ----
app.get('/rls', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const rules = (await sql`
    SELECT id, table_name, field, operator, value, created_at
    FROM livre_auth.rls_rules
    WHERE project_id = ${ctx.projectId}
    ORDER BY table_name, created_at
  `) as any[];

  const rlsState = (await sql`
    SELECT c.relname AS table_name, c.relrowsecurity AS enabled
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${ctx.schema} AND c.relkind = 'r'
  `) as any[];

  const enabledMap: Record<string, boolean> = {};
  for (const r of rlsState) enabledMap[r.table_name] = r.enabled;

  return { rules, rlsEnabled: enabledMap };
});

app.post('/rls', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const table = String(request.body?.table_name || '').trim();
  const field = String(request.body?.field || '').trim();
  const operator = String(request.body?.operator || '').trim();
  const value = request.body?.value === undefined || request.body?.value === null
    ? null
    : String(request.body.value);

  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }
  const cols = await columnNames(ctx.schema, table);
  if (!cols.includes(field)) {
    return reply.code(400).send({ error: 'Campo não encontrado' });
  }
  if (!RLS_OPERATORS.has(operator)) {
    return reply.code(400).send({ error: 'Operador inválido' });
  }

  const [rule] = (await sql`
    INSERT INTO livre_auth.rls_rules (project_id, table_name, field, operator, value)
    VALUES (${ctx.projectId}, ${table}, ${field}, ${operator}, ${value})
    RETURNING id, table_name, field, operator, value, created_at
  `) as any[];

  const applied = await applyRlsPolicies(ctx, table);
  return { rule, applied };
});

app.delete('/rls/:id', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const [rule] = (await sql`
    DELETE FROM livre_auth.rls_rules
    WHERE id = ${request.params.id} AND project_id = ${ctx.projectId}
    RETURNING table_name
  `) as any[];
  if (!rule) return reply.code(404).send({ error: 'Regra não encontrada' });
  const applied = await applyRlsPolicies(ctx, rule.table_name);
  return { ok: true, applied };
});

// Torna a tabela publicamente visivel (remove regras e desliga RLS)
app.post('/rls/:table/public', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const { table } = request.params;
  if (!(await tableExists(ctx.schema, table))) {
    return reply.code(404).send({ error: 'Tabela não encontrada' });
  }
  await sql`DELETE FROM livre_auth.rls_rules
            WHERE project_id = ${ctx.projectId} AND table_name = ${table}`;
  const applied = await applyRlsPolicies(ctx, table);
  return { ok: true, applied };
});

// ---- Tokens (admin) ----
app.post('/api-tokens', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const name = String(request.body?.name || '').trim() || 'API token';
  const token = 'lv_' + randomBytes(24).toString('hex');
  const prefix = token.slice(0, 10) + '…';

  const ctxUser =
    typeof request.body?.context_user_id === 'string' &&
    UUID_RE.test(request.body.context_user_id)
      ? request.body.context_user_id
      : null;
  const ctxTenant =
    typeof request.body?.context_tenant_id === 'string' &&
    UUID_RE.test(request.body.context_tenant_id)
      ? request.body.context_tenant_id
      : null;

  const permissions =
    request.body?.permissions && typeof request.body.permissions === "object"
      ? (request.body.permissions as Record<string, boolean>)
      : {};

  const [apiToken] = (await sql`
    INSERT INTO livre_auth.api_tokens
      (project_id, name, token_prefix, token_hash, context_user_id, context_tenant_id, permissions)
    VALUES (${ctx.projectId}, ${name}, ${prefix}, ${hashApiToken(token)}, ${ctxUser}::uuid, ${ctxTenant}::uuid, ${JSON.stringify(permissions)}::jsonb)
    RETURNING id, name, token_prefix, created_at, last_used_at, revoked,
              context_user_id, context_tenant_id, permissions
  `) as any[];

  // O token em texto puro só é retornado UMA vez.
  return { token, apiToken };
});

app.delete('/api-tokens/:id', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;
  const [row] = (await sql`
    UPDATE livre_auth.api_tokens SET revoked = TRUE
    WHERE id = ${request.params.id} AND project_id = ${ctx.projectId}
    RETURNING id
  `) as any[];
  if (!row) return reply.code(404).send({ error: 'Token não encontrado' });
  return { ok: true };
});

// ---- Autenticação nativa por projeto (/public/auth/:project/...) ----
// O :project aceita o slug ou a public_key do projeto.

async function getProjectByRef(ref: string) {
  const clean = String(ref || '').trim();
  if (!clean) return null;
  if (UUID_RE.test(clean)) {
    const [project] = (await sql`
      SELECT id, name, slug, schema_name, public_key, active
      FROM livre_auth.projects
      WHERE id = ${clean} OR public_key = ${clean}
      LIMIT 1
    `) as any[];
    return project || null;
  }
  const [project] = (await sql`
    SELECT id, name, slug, schema_name, public_key, active
    FROM livre_auth.projects
    WHERE slug = ${clean}
    LIMIT 1
  `) as any[];
  return project || null;
}

function publicUser(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    slug: row.slug,
    email_confirmed: row.email_confirmed,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function projectUserFromRequest(request: any, projectId: string) {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const payload = await verifyToken(header.slice(7));
    if (payload.role !== 'project_user' || payload.project_id !== projectId) return null;
    return payload;
  } catch {
    return null;
  }
}

app.post('/public/auth/:project/signup', async (request: any, reply) => {
  const project = await getProjectByRef(request.params.project);
  if (!project?.schema_name) return reply.code(404).send({ error: 'Projeto não encontrado' });

  const email = String(request.body?.email || '').trim();
  const password = String(request.body?.password || '');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return reply.code(400).send({ error: 'Informe um e-mail válido' });
  }
  if (password.length < 6) {
    return reply.code(400).send({ error: 'A senha deve ter pelo menos 6 caracteres' });
  }

  try {
    const schema = qident(project.schema_name);
    const [existing] = (await sql.unsafe(
      `SELECT 1 FROM ${schema}."${USERS_TABLE}" WHERE lower(email) = lower($1) LIMIT 1`,
      [email]
    )) as any[];
    if (existing) {
      return reply.code(409).send({ error: 'Já existe um usuário com este e-mail' });
    }

    const cols = await columnNames(project.schema_name, USERS_TABLE);
    const data: Record<string, any> = {
      email,
      password_hash: hashPassword(password),
    };

    // Campos adicionais permitidos (ex.: campos criados pelo usuário no data type User).
    const extraBlocked = new Set([
      'id', 'email', 'password', 'password_hash', 'created_at', 'updated_at',
      'email_confirmed', 'token_version',
    ]);
    for (const key of Object.keys(request.body || {})) {
      if (extraBlocked.has(key)) continue;
      if (!cols.includes(key)) continue;
      const value = request.body[key];
      if (value !== undefined && value !== null && value !== '') data[key] = value;
    }

    if (!String(data.slug || '').trim()) {
      data.slug = await uniqueSlug(project.schema_name, USERS_TABLE, email.split('@')[0]);
    }

    const keys = Object.keys(data).filter(
      (k) => cols.includes(k) && data[k] !== undefined && data[k] !== ''
    );
    const [user] = (await sql.unsafe(
      `INSERT INTO ${schema}."${USERS_TABLE}" (${keys.map(qident).join(', ')})
       VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})
       RETURNING id, email, slug, email_confirmed, created_at, updated_at, token_version`,
      keys.map((k) => data[k])
    )) as any[];

    const token = await signToken({
      sub: user.id,
      email: user.email,
      project_id: project.id,
      role: 'project_user',
      type: 'project_user',
      v: user.token_version || 0,
    });
    return { token, user: publicUser(user) };
  } catch (err: any) {
    if (err?.code === '23505') {
      return reply.code(409).send({ error: 'Já existe um usuário com este e-mail' });
    }
    return reply.code(400).send({ error: err.message });
  }
});

app.post('/public/auth/:project/login', async (request: any, reply) => {
  const project = await getProjectByRef(request.params.project);
  if (!project?.schema_name) return reply.code(404).send({ error: 'Projeto não encontrado' });

  const email = String(request.body?.email || '').trim();
  const password = String(request.body?.password || '');
  if (!email || !password) {
    return reply.code(400).send({ error: 'Informe e-mail e senha' });
  }

  try {
    const schema = qident(project.schema_name);
    const [user] = (await sql.unsafe(
      `SELECT id, email, password_hash, slug, email_confirmed, created_at, updated_at, token_version
       FROM ${schema}."${USERS_TABLE}" WHERE lower(email) = lower($1) LIMIT 1`,
      [email]
    )) as any[];

    if (!user || !verifyPassword(password, user.password_hash)) {
      return reply.code(401).send({ error: 'E-mail ou senha incorretos' });
    }

    const token = await signToken({
      sub: user.id,
      email: user.email,
      project_id: project.id,
      role: 'project_user',
      type: 'project_user',
      v: user.token_version || 0,
    });
    return { token, user: publicUser(user) };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

app.get('/public/auth/:project/me', async (request: any, reply) => {
  const project = await getProjectByRef(request.params.project);
  if (!project?.schema_name) return reply.code(404).send({ error: 'Projeto não encontrado' });

  const payload = await projectUserFromRequest(request, project.id);
  if (!payload) return reply.code(401).send({ error: 'Token de usuário inválido ou ausente' });

  try {
    const schema = qident(project.schema_name);
    const [user] = (await sql.unsafe(
      `SELECT id, email, slug, email_confirmed, created_at, updated_at, token_version
       FROM ${schema}."${USERS_TABLE}" WHERE id = $1 LIMIT 1`,
      [payload.sub]
    )) as any[];
    if (!user || (user.token_version || 0) !== (payload.v || 0)) {
      return reply.code(401).send({ error: 'Sessão expirada. Faça login novamente.' });
    }
    return { user: publicUser(user) };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

app.post('/public/auth/:project/logout', async (request: any, reply) => {
  const project = await getProjectByRef(request.params.project);
  if (!project?.schema_name) return reply.code(404).send({ error: 'Projeto não encontrado' });

  const payload = await projectUserFromRequest(request, project.id);
  if (!payload) return reply.code(401).send({ error: 'Token de usuário inválido ou ausente' });

  try {
    const schema = qident(project.schema_name);
    // Incrementa a versão do token: invalida os tokens emitidos antes do logout.
    await sql.unsafe(
      `UPDATE ${schema}."${USERS_TABLE}"
       SET token_version = token_version + 1, updated_at = NOW()
       WHERE id = $1`,
      [payload.sub]
    );
    return { ok: true };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

// ---- Endpoints públicos (exigem token; sujeitos a RLS) ----
app.get('/public/_meta', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'read');
  if (!tokenRow) return;
  const settings = await getApiSettings(tokenRow.project_id);
  const tables = (await sql`
    SELECT table_name FROM livre_auth.project_api_exposed_tables
    WHERE project_id = ${tokenRow.project_id} ORDER BY table_name
  `) as any[];
  return {
    data_api_enabled: settings?.data_api_enabled ?? false,
    workflow_api_enabled: settings?.workflow_api_enabled ?? false,
    tables: tables.map((t) => t.table_name),
  };
});

app.get('/public/:table', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'read');
  if (!tokenRow) return;
  const { table } = request.params;
  if (!(await requirePublicTable(tokenRow, table, reply))) return;

  const meta = await columnMetadata(tokenRow.schema_name, table);
  const cols = meta.filter((c) => !HIDDEN_COLUMNS.has(c.name));
  if (!cols.length) return { data: [], total: 0, limit: 0, offset: 0, next_cursor: null };

  const configuredMax = parseInt(process.env.API_MAX_LIMIT || '1000', 10);
  let parsed;
  try {
    parsed = parseListQuery(request.query || {}, {
      columns: meta,
      hiddenColumns: HIDDEN_COLUMNS,
      defaultLimit: 50,
      maxLimit: Number.isFinite(configuredMax) && configuredMax > 0 ? configuredMax : 1000,
    });
  } catch (err: any) {
    if (err instanceof QueryError) return reply.code(400).send({ error: err.message });
    throw err;
  }

  const countMode = countModeFromHeader(request.headers.prefer);
  const qualified = `${qident(tokenRow.schema_name)}.${qident(table)}`;

  try {
    const result = await withRlsContext(tokenRow, async (tx) => {
      const rows = (await tx.unsafe(
        `SELECT ${parsed.selectSql} FROM ${qualified} ${parsed.whereSql}
         ORDER BY ${parsed.orderSql} LIMIT ${parsed.limit} OFFSET ${parsed.offset}`,
        parsed.params
      )) as any[];

      let total: number | null = null;
      if (countMode === 'exact') {
        const [countRow] = (await tx.unsafe(
          `SELECT count(*)::int AS count FROM ${qualified} ${parsed.whereSql}`,
          parsed.params
        )) as any[];
        total = countRow.count;
      }
      return { rows, total };
    });

    const lastRow = result.rows[result.rows.length - 1];
    const nextCursor =
      parsed.cursorMode && result.rows.length === parsed.limit && lastRow
        ? nextCursorFromRow(lastRow, parsed.orderFields)
        : null;

    return {
      data: result.rows,
      total: result.total,
      limit: parsed.limit,
      offset: parsed.offset,
      next_cursor: nextCursor,
    };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

app.get('/public/:table/:id', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'read');
  if (!tokenRow) return;
  const { table, id } = request.params;
  if (!(await requirePublicTable(tokenRow, table, reply))) return;

  const allCols = await columnNames(tokenRow.schema_name, table);
  const cols = allCols.filter((n) => !HIDDEN_COLUMNS.has(n));
  const qualified = `${qident(tokenRow.schema_name)}.${qident(table)}`;
  try {
    const row = await withRlsContext(tokenRow, async (tx) => {
      const [r] = (await tx.unsafe(
        `SELECT ${cols.map(qident).join(', ')} FROM ${qualified}
         WHERE id::text = $1 LIMIT 1`,
        [id]
      )) as any[];
      return r;
    });
    if (!row) return reply.code(404).send({ error: 'Registro não encontrado' });
    return { data: row };
  } catch (err: any) {
    return reply.code(400).send({ error: err.message });
  }
});

app.post('/public/:table', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'write');
  if (!tokenRow) return;
  const { table } = request.params;
  if (!(await requirePublicTable(tokenRow, table, reply))) return;

  try {
    const result = await withIdempotency(request, tokenRow, `/public/${table}`, async () => {
      const body = request.body || {};
      const allCols = await columnNames(tokenRow.schema_name, table);
      const cols = allCols.filter((n) => !HIDDEN_COLUMNS.has(n));
      const prepared = await prepareInsert(
        tokenRow.schema_name,
        table,
        body,
        cols,
        tokenRow.context_user_id
      );
      if (prepared.error) throw new Error(prepared.error);
      const keys = prepared.keys;
      if (!keys.length) throw new Error('Nenhum campo válido informado');
      const values = prepared.values;
      const returningCols = cols;
      const qualified = `${qident(tokenRow.schema_name)}.${qident(table)}`;
      const rows = await withRlsContext(tokenRow, async (tx) => {
        return insertWithSlugRetry(
          tx,
          qualified,
          keys,
          values,
          returningCols,
          tokenRow.schema_name,
          table,
          prepared.data ?? body
        );
      });
      return rows[0];
    });

    await writeAudit({
      userId: tokenRow.context_user_id ?? null,
      projectId: tokenRow.project_id,
      tenantId: tokenRow.context_tenant_id ?? null,
      action: 'insert',
      resource: table,
      details: { id: (result.data as any)?.id ?? null },
      ipAddress: request.ip,
    });

    return reply.code(201).send({ data: result.data });
  } catch (err: any) {
    if (err instanceof IdempotencyError) {
      return reply.code(409).send({ error: err.message });
    }
    return reply.code(400).send({ error: err.message });
  }
});

app.patch('/public/:table/:id', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'write');
  if (!tokenRow) return;
  const { table, id } = request.params;
  if (!(await requirePublicTable(tokenRow, table, reply))) return;

  const result = await withIdempotency(request, tokenRow, `/public/${table}/${id}`, async () => {
    const body = request.body || {};
    const allCols = await columnNames(tokenRow.schema_name, table);
    const cols = allCols.filter((n) => !HIDDEN_COLUMNS.has(n) && n !== 'id');
    const prepared = prepareUpdate(table, body, cols);
    if (prepared.error) throw new Error(prepared.error);
    const keys = prepared.keys;
    if (!keys.length) throw new Error('Nenhum campo válido informado');
    const values = prepared.values;
    values.push(id);
    const qualified = `${qident(tokenRow.schema_name)}.${qident(table)}`;
    const updatedAt = allCols.includes('updated_at') && !keys.includes('updated_at')
      ? `, ${qident('updated_at')} = NOW()`
      : '';
    const row = await withRlsContext(tokenRow, async (tx) => {
      const [r] = (await tx.unsafe(
        `UPDATE ${qualified}
         SET ${keys.map((k, i) => `${qident(k)} = $${i + 1}`).join(', ')}${updatedAt}
         WHERE id::text = $${values.length}
         RETURNING ${cols.map(qident).join(', ')}`,
        values
      )) as any[];
      return r;
    });
    if (!row) throw new Error('Registro não encontrado');
    return row;
  });

  await writeAudit({
    userId: tokenRow.context_user_id ?? null,
    projectId: tokenRow.project_id,
    tenantId: tokenRow.context_tenant_id ?? null,
    action: 'update',
    resource: table,
    details: { id: (result.data as any)?.id ?? id },
    ipAddress: request.ip,
  });

  return reply.code(200).send({ data: result.data });
});

app.delete('/public/:table/:id', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'write');
  if (!tokenRow) return;
  const { table, id } = request.params;
  if (!(await requirePublicTable(tokenRow, table, reply))) return;

  try {
    const result = await withIdempotency(request, tokenRow, `/public/${table}/${id}`, async () => {
      const qualified = `${qident(tokenRow.schema_name)}.${qident(table)}`;
      const deleted = await withRlsContext(tokenRow, async (tx) => {
        const rows = (await tx.unsafe(
          `DELETE FROM ${qualified} WHERE id::text = $1 RETURNING id`,
          [id]
        )) as any[];
        return rows.length;
      });
      if (!deleted) throw new Error('Registro não encontrado');
      return { ok: true };
    });

    await writeAudit({
      userId: tokenRow.context_user_id ?? null,
      projectId: tokenRow.project_id,
      tenantId: tokenRow.context_tenant_id ?? null,
      action: 'delete',
      resource: table,
      details: { id },
      ipAddress: request.ip,
    });

    return reply.code(200).send(result.data);
  } catch (err: any) {
    if (err instanceof IdempotencyError) return reply.code(409).send({ error: err.message });
    const msg = err instanceof Error ? err.message : 'Erro ao excluir';
    const status = msg === 'Registro não encontrado' ? 404 : 400;
    return reply.code(status).send({ error: msg });
  }
});

// ---- Tasks (fila de execução) ----

app.post('/tasks', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;

  const name = String(request.body?.name || '').trim();
  if (!isValidFunctionName(name)) {
    return reply.code(400).send({ error: 'Nome de função inválido' });
  }
  // Validação do catálogo + allowlist antes de criar a task.
  const meta = await loadRpcFunctionInfo(ctx.schema, name);
  if (!meta) return reply.code(404).send({ error: `Função não encontrada no projeto: "${name}"` });
  if (meta.isSecurityDefiner) {
    return reply.code(403).send({ error: `A função "${name}" é SECURITY DEFINER e não pode ser executada` });
  }
  if (meta.argCount !== 1) {
    return reply.code(400).send({ error: `A função "${name}" deve receber exatamente 1 argumento (jsonb); possui ${meta.argCount}` });
  }

  const allowedNow = await isRpcAllowed(ctx.projectId, name);
  if (!allowedNow) {
    return reply.code(403).send({ error: `Função não autorizada para RPC: "${name}"` });
  }

  const payload = (request.body?.payload ?? {}) as Record<string, any>;
  const contextUserId =
    typeof request.body?.context_user_id === 'string' && UUID_RE.test(request.body.context_user_id)
      ? request.body.context_user_id
      : null;
  const contextTenantId =
    typeof request.body?.context_tenant_id === 'string' && UUID_RE.test(request.body.context_tenant_id)
      ? request.body.context_tenant_id
      : null;

  const [task] = (await sql`
    INSERT INTO livre_auth.tasks (project_id, name, payload, context_user_id, context_tenant_id, status)
    VALUES (${ctx.projectId}, ${name}, ${JSON.stringify(payload)}::jsonb, ${contextUserId}::uuid, ${contextTenantId}::uuid, 'pending')
    RETURNING id, project_id, name, payload, context_user_id, context_tenant_id, status, attempts, max_attempts, run_at, created_at, updated_at
  `) as any[];

  return reply.code(201).send({ data: task });
});

app.get('/tasks', async (request: any, reply) => {
  const ctx = await requireProject(request, reply);
  if (!ctx) return;

  const tasks = (await sql`
    SELECT id, project_id, name, payload, context_user_id, context_tenant_id, status, attempts, max_attempts, last_error, run_at, created_at, updated_at
    FROM livre_auth.tasks
    WHERE project_id = ${ctx.projectId}
    ORDER BY created_at DESC
    LIMIT 100
  `) as any[];

  return { data: tasks };
});

// ---- RPC (allowlist por projeto) ----

/** Verifica se a função está na allowlist de RPC do projeto. */
async function isRpcAllowed(projectId: string, functionName: string) {
  const [row] = (await sql`
    SELECT 1 FROM livre_auth.project_rpc_allowed
    WHERE project_id = ${projectId} AND function_name = ${functionName}
  `) as any[];
  return !!row;
}

/** Habilita/desabilita a execução de uma função via API pública. */
async function setRpcAllowed(projectId: string, schema: string, functionName: string, allowed: boolean) {
  if (!isValidFunctionName(functionName)) {
    throw new RpcError('Nome de função inválido');
  }
  // Validação completa (existência, assinatura e privilégios) via catálogo.
  await assertRpcCallable(sql, schema, functionName);

  if (allowed) {
    await sql.unsafe(
      `GRANT EXECUTE ON FUNCTION ${qident(schema)}.${qident(functionName)}(jsonb) TO authenticated`
    );
  } else {
    await sql`
      DELETE FROM livre_auth.project_rpc_allowed
      WHERE project_id = ${projectId} AND function_name = ${functionName}
    `;
  }
}

/** Metadados de uma função do projeto (via role admin, fora do contexto RLS). */
async function loadRpcFunctionInfo(schema: string, name: string) {
  if (!isValidFunctionName(name)) return null;
  const rows = (await sql`
    SELECT p.proname AS name,
           p.pronargs AS arg_count,
           p.prosecdef AS security_definer,
           pg_get_function_result(p.oid) AS return_type
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ${schema} AND p.proname = ${name}
    LIMIT 1
  `) as any[];
  if (!rows.length) return null;
  return {
    name: rows[0].name as string,
    argCount: Number(rows[0].arg_count),
    isSecurityDefiner: !!rows[0].security_definer,
    returnType: (rows[0].return_type || 'void') as string,
  };
}

/** Lista as funções do schema do projeto, marcando as elegíveis para RPC. */
async function listProjectFunctions(schema: string) {
  const rows = (await sql`
    SELECT p.proname AS name,
           pg_get_function_arguments(p.oid) AS args,
           pg_get_function_result(p.oid) AS returns,
           p.prosecdef AS security_definer,
           p.pronargs AS arg_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ${schema}
    ORDER BY p.proname
  `) as any[];
  return rows.map((f) => ({
    name: f.name as string,
    args: f.args as string,
    returns: f.returns as string,
    security_definer: !!f.security_definer,
    arg_count: Number(f.arg_count),
    eligible: !f.security_definer && Number(f.arg_count) === 1,
  }));
}

// Executa uma função RPC autorizada, dentro do contexto RLS do token.
app.post('/public/rpc/:name', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'rpc');
  if (!tokenRow) return;
  const { name } = request.params;

  if (!isValidFunctionName(name)) {
    return reply.code(400).send({ error: 'Nome de função inválido' });
  }
  if (!(await isRpcAllowed(tokenRow.project_id, name))) {
    return reply.code(403).send({ error: `Função não autorizada para RPC: "${name}"` });
  }

  const payload = request.body ?? {};
  const result = await withIdempotency(request, tokenRow, `/public/rpc/${name}`, async () => {
    // Validação do catálogo (conexão administrativa): garante que a função
    // existe, não é SECURITY DEFINER e aceita apenas `payload jsonb`.
    await assertRpcCallable(sql, tokenRow.schema_name, name);

    const rows = await withRlsContext(tokenRow, async (tx) => {
      const res = (await tx.unsafe(
        buildRpcCall(tokenRow.schema_name, name),
        [JSON.stringify(payload)]
      )) as any[];
      return res;
    });
    return { data: rows.length === 1 ? rows[0] : rows };
  });

  await writeAudit({
    userId: tokenRow.context_user_id ?? null,
    projectId: tokenRow.project_id,
    tenantId: tokenRow.context_tenant_id ?? null,
    action: 'rpc',
    resource: `rpc:${name}`,
    details: { function: name, result_rows: Array.isArray((result.data as any) || []) ? (result.data as any).length : 1 },
    ipAddress: request.ip,
  });

  return reply.code(200).send(result.data);
});

// ---- Transação em lote (operações atômicas) ----
app.post('/public/transaction', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'rpc');
  if (!tokenRow) return;

  const settings = await getApiSettings(tokenRow.project_id);
  if (!settings?.data_api_enabled) {
    return reply.code(403).send({ error: 'Data API desabilitada' });
  }

  let operations;
  try {
    operations = parseBatchOperations(request.body);
  } catch (err: any) {
    if (err instanceof RpcError) return reply.code(err.statusCode).send({ error: err.message });
    return reply.code(400).send({ error: err.message });
  }

  // Validação prévia (antes de abrir a transação): allowlist + catálogo.
  // Qualquer falha aqui impede a abertura da transação.
  try {
    for (const op of operations) {
      if (op.method !== 'rpc') continue;
      const fn = op.function!;
      if (!(await isRpcAllowed(tokenRow.project_id, fn))) {
        throw new RpcError(`Função não autorizada para RPC: "${fn}"`, 403);
      }
      await assertRpcCallable(sql, tokenRow.schema_name, fn);
    }
  } catch (err: any) {
    if (err instanceof RpcError) return reply.code(err.statusCode).send({ error: err.message });
    return reply.code(400).send({ error: err.message });
  }

  try {
    const results = await withRlsContext(tokenRow, async (tx) => {
      // Timeouts defensivos: nada pode segurar locks indefinidamente.
      await tx`SET LOCAL statement_timeout = '5s'`;
      await tx`SET LOCAL lock_timeout = '2s'`;
      await tx`SET LOCAL idle_in_transaction_session_timeout = '10s'`;

      const out: any[] = [];
      for (const op of operations) {
        if (op.method === 'rpc') {
          const fn = op.function!;
          const rows = (await tx.unsafe(
            buildRpcCall(tokenRow.schema_name, fn),
            [JSON.stringify(op.payload ?? {})]
          )) as any[];
          out.push({ method: 'rpc', function: fn, data: rows.length === 1 ? rows[0] : rows });
          continue;
        }

        const table = op.table!;
        // Validação interna (não responde aqui): dentro da transação qualquer
        // erro precisa ser lançado para que ocorra o ROLLBACK.
        if (!(await tableExists(tokenRow.schema_name, table))) {
          throw new RpcError(`Tabela não encontrada: "${table}"`, 404);
        }
        if (!(await isTableExposed(tokenRow.project_id, table))) {
          throw new RpcError(`Tabela não exposta na API: "${table}"`, 403);
        }

        const allCols = await columnNamesTx(tx, tokenRow.schema_name, table);
        const cols = allCols.filter((n: string) => !HIDDEN_COLUMNS.has(n));
        const qualified = `${qident(tokenRow.schema_name)}.${qident(table)}`;

        if (op.method === 'insert') {
          const prepared = await prepareInsert(
            tokenRow.schema_name,
            table,
            op.data ?? {},
            cols,
            tokenRow.context_user_id,
            tx
          );
          if (prepared.error) throw new RpcError(prepared.error);
          if (!prepared.keys.length) throw new RpcError('Nenhum campo válido informado');
          const rows = await insertWithSlugRetry(
            tx,
            qualified,
            prepared.keys,
            prepared.values,
            cols,
            tokenRow.schema_name,
            table,
            prepared.data ?? op.data ?? {}
          );
          out.push({ method: 'insert', table, data: rows[0] });
        } else if (op.method === 'update') {
          const updCols = cols.filter((n: string) => n !== 'id');
          const prepared = prepareUpdate(table, op.data ?? {}, updCols);
          if (prepared.error) throw new RpcError(prepared.error);
          if (!prepared.keys.length) throw new RpcError('Nenhum campo válido informado');
          const values = [...prepared.values, op.id];
          const updatedAt = allCols.includes('updated_at') && !prepared.keys.includes('updated_at')
            ? `, ${qident('updated_at')} = NOW()`
            : '';
          const [row] = (await tx.unsafe(
            `UPDATE ${qualified}
             SET ${prepared.keys.map((k, i) => `${qident(k)} = $${i + 1}`).join(', ')}${updatedAt}
             WHERE id::text = $${values.length}
             RETURNING ${cols.map(qident).join(', ')}`,
            values
          )) as any[];
          if (!row) throw new RpcError('Registro não encontrado', 404);
          out.push({ method: 'update', table, data: row });
        } else {
          const rows = (await tx.unsafe(
            `DELETE FROM ${qualified} WHERE id::text = $1 RETURNING id`,
            [op.id]
          )) as any[];
          if (!rows.length) throw new RpcError('Registro não encontrado', 404);
          out.push({ method: 'delete', table, data: { id: rows[0].id } });
        }
      }
      return out;
    });

    return { data: results, committed: true };
  } catch (err: any) {
    if (err instanceof RpcError) return reply.code(err.statusCode).send({ error: err.message });
    return reply.code(400).send({ error: err.message, committed: false });
  }
});

// Workflow API (placeholder funcional: recebe POST e devolve o payload)
app.post('/public/wf/:name', async (request: any, reply) => {
  const tokenRow = await requireApiToken(request, reply, 'rpc');
  if (!tokenRow) return;
  const settings = await getApiSettings(tokenRow.project_id);
  if (!settings?.workflow_api_enabled) {
    return reply.code(403).send({ error: 'Workflow API desabilitada' });
  }
  return {
    ok: true,
    workflow: request.params.name,
    received: request.body ?? null,
    timestamp: new Date().toISOString(),
  };
});

// Inicialização

try {
  await runMigrations();
  console.log('✅ Migrações aplicadas');
} catch (err) {
  console.error('❌ Falha ao aplicar migrações:', err);
}

try {
  await ensureBucket();
  console.log(`✅ Bucket "${BUCKET}" pronto`);
} catch (err) {
  console.error('❌ MinIO indisponível (uploads desativados):', err);
}

// ============================================================
// BACKUPS (dashboard, jobs, schedules, storage, restore)
// ============================================================

const BACKUP_TASK_NAMES: Record<string, string> = {
  full: 'backup_full',
  schema: 'backup_schema',
  files: 'backup_files',
};

function backupTaskName(type: string) {
  return BACKUP_TASK_NAMES[type] || `backup_${type}`;
}

function backupStamp(d: Date = new Date()) {
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
  return ymd;
}

async function createBackupTask(type: string, payload: Record<string, any>, contextUserId: string | null) {
  const taskName = backupTaskName(type);
  const task = await sql`
    INSERT INTO libre_auth.tasks (project_id, name, payload, context_user_id, context_tenant_id, status)
    VALUES (NULL, ${taskName}, ${JSON.stringify(payload)}::jsonb, ${contextUserId}, NULL, 'pending')
    RETURNING id, project_id, name, payload, context_user_id, context_tenant_id, status, attempts, max_attempts, last_error, run_at, created_at, updated_at
  ` as any[];
  return task[0];
}

async function createBackupJob(params: {
  type: string;
  name: string;
  schemas?: string[];
  db?: string;
  destination?: string;
  bucket?: string;
  prefix?: string;
  contextUserId?: string | null;
}): Promise<{ job: any; task: any }> {
  const { type, name, schemas, db, destination, bucket, prefix, contextUserId } = params;
  const job = await sql`
    INSERT INTO libre_auth.backup_jobs (task_id, type, name, status, destination, run_at, context_user_id)
    VALUES (NULL, ${type}, ${name}, 'pending', ${destination || 'local'}, now(), ${contextUserId ?? null})
    RETURNING *
  ` as any[];
  const created = job[0];
  const payload: Record<string, any> = { job_id: created.id, type, destination: destination || 'local' };
  if (schemas && schemas.length) payload.schemas = schemas;
  if (db) payload.db = db;
  if (bucket) payload.bucket = bucket;
  if (prefix) payload.prefix = prefix;
  const task = await createBackupTask(type, payload, contextUserId ?? null);
  await sql`UPDATE libre_auth.backup_jobs SET task_id = ${task.id} WHERE id = ${created.id}`;
  return { job: created, task };
}

// Dashboard de backups: totais, último backup, storage e próximo agendamento.
app.get('/backups/dashboard', async () => {
  const [jobs] = await sql`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
      COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
      COUNT(*) FILTER (WHERE status = 'running')::int AS running,
      COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
    FROM libre_auth.backup_jobs
  ` as any[];
  const [lastBackup] = await sql`
    SELECT id, task_id, type, name, status, size_bytes, sha256, pg_version, error, finished_at, created_at, updated_at
    FROM libre_auth.backup_jobs
    ORDER BY finished_at DESC NULLS LAST, created_at DESC
    LIMIT 1
  ` as any[];
  const schedules = (await sql`
    SELECT id, name, type, enabled, frequency, time, day_of_week, day_of_month, schemas, destination, retention_days, status, last_run_at, next_run_at, created_at, updated_at
    FROM libre_auth.backup_schedules
    ORDER BY created_at DESC
  `) as any[];
  const nextSchedule = schedules.find((s) => s.enabled && s.status === 'active') || null;
  const [config] = await sql`
    SELECT destination, retention_days, encryption_enabled FROM libre_auth.backup_configurations WHERE id = 1
  ` as any[];
  const [agg] = await sql`
    SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM libre_auth.backup_jobs WHERE status = 'completed'
  ` as any[];
  const capacityBytes = Number(process.env.BACKUP_STORAGE_CAPACITY_MB || '51200') * 1024 * 1024;

  return {
    data: {
      jobs: {
        total: jobs?.total ?? 0,
        completed: jobs?.completed ?? 0,
        failed: jobs?.failed ?? 0,
        running: jobs?.running ?? 0,
        cancelled: jobs?.cancelled ?? 0,
      },
      lastBackup,
      nextSchedule,
      storage: {
        destination: config?.destination ?? 'local',
        retention_days: config?.retention_days ?? 7,
        encryption_enabled: !!config?.encryption_enabled,
        used_bytes: agg?.total_bytes ?? 0,
        capacity_bytes: capacityBytes,
      },
    },
  };
});

// Criar backup manual (full / schema / files) → task na fila.
app.post('/backups', async (request: any, reply) => {
  if (!(await requireAdmin(request, reply))) return;
  const body = request.body || {};
  const type = String(body.type || 'full');
  if (!['full', 'schema', 'files'].includes(type)) {
    return reply.code(400).send({ error: 'Tipo de backup inválido. Use: full, schema ou files' });
  }
  const schemas: string[] = Array.isArray(body.schemas)
    ? body.schemas.map((s: any) => String(s)).filter((s: string) => /^[a-z_][a-z0-9_]*$/.test(s))
    : [];
  const stamp = backupStamp();
  const jobName = `${type}_${stamp}`;

  try {
    const { job, task } = await createBackupJob({
      type,
      name: jobName,
      schemas,
      db: body.db ? String(body.db) : process.env.PGDATABASE || undefined,
      destination: body.destination ? String(body.destination) : undefined,
      bucket: body.bucket ? String(body.bucket) : undefined,
      prefix: body.prefix ? String(body.prefix) : undefined,
      contextUserId: (request as any).user?.sub ?? null,
    });

    return reply.code(201).send({ data: { job, task } });
  } catch (err: any) {
    return reply.code(500).send({ error: err.message || 'Erro ao criar backup' });
  }
});

// Listar jobs de backup (histórico) com filtros.
app.get('/backups', async (request: any, reply) => {
  const status = String(request.query?.status || '');
  const type = String(request.query?.type || '');
  const projectId = String(request.query?.project_id || '');
  const schema = String(request.query?.schema || '');
  const limit = Math.min(Math.max(parseInt(String(request.query?.limit || '50'), 10) || 50, 1), 200);
  const offset = Math.max(parseInt(String(request.query?.offset || '0'), 10) || 0, 0);

  const conditions: string[] = [];
  const params: any[] = [];
  if (status) { params.push(status); conditions.push(`status = $${params.length}`); }
  if (type) { params.push(type); conditions.push(`type = $${params.length}`); }
  if (projectId) { params.push(projectId); conditions.push(`project_id = $${params.length}`); }
  if (schema) { params.push(schema); conditions.push(`schema_name = $${params.length}`); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const jobs = (await sql.unsafe(
    `SELECT id, task_id, type, name, status, destination, file_key, size_bytes, sha256, pg_version, error, duration_ms, finished_at, created_at, updated_at
    FROM libre_auth.backup_jobs
    ${where}
    ORDER BY created_at DESC
    LIMIT $${limit} OFFSET $${offset}`,
    [...params, limit, offset]
  )) as any[];

  const [{ total }] = await sql.unsafe(
    `SELECT COUNT(*)::int AS total FROM libre_auth.backup_jobs
    ${where}`,
    params
  ) as any[];

  return { data: { jobs, total, limit, offset } };
});

// Storage atual (destino, retentção, capacidade e uso).
app.get('/backups/storage', async () => {
  const [config] = await sql`
    SELECT destination, retention_days, encryption_enabled FROM libre_auth.backup_configurations WHERE id = 1
  ` as any[];
  const [agg] = await sql`
    SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM libre_auth.backup_jobs WHERE status = 'completed'
  ` as any[];
  const capacityBytes = Number(process.env.BACKUP_STORAGE_CAPACITY_MB || '51200') * 1024 * 1024;
  return {
    data: {
      destination: config?.destination ?? 'local',
      retention_days: config?.retention_days ?? 7,
      encryption_enabled: !!config?.encryption_enabled,
      used_bytes: agg?.total_bytes ?? 0,
      capacity_bytes: capacityBytes,
    },
  };
});

// Listar schedules de backup.
app.get('/backups/schedules', async () => {
  const schedules = (await sql`
    SELECT id, name, type, enabled, frequency, time, day_of_week, day_of_month, schemas, destination, retention_days, status, last_run_at, next_run_at, created_at, updated_at
    FROM libre_auth.backup_schedules
    ORDER BY created_at DESC
  `) as any[];
  return { data: schedules };
});

// Criar schedule de backup (dispara task conforme frequência).
app.post('/backups/schedules', async (request: any, reply) => {
  if (!(await requireAdmin(request, reply))) return;
  const body = request.body || {};
  const type = String(body.type || 'full');
  const name = String(body.name || `backup_${type}`);
  const enabled = body.enabled === undefined ? true : !!body.enabled;
  const frequency = ['daily', 'weekly', 'monthly'].includes(String(body.frequency || 'daily')) ? String(body.frequency) : 'daily';
  const time = String(body.time || '03:00');
  const dayOfWeek = body.day_of_week != null ? Number(body.day_of_week) : null;
  const dayOfMonth = body.day_of_month != null ? Number(body.day_of_month) : null;
  const schemas = Array.isArray(body.schemas) ? body.schemas.map((s: any) => String(s)) : [];
  const destination = String(body.destination || 'local');
  const retentionDays = Number(body.retention_days || 7);

  let nextRunAt: Date | null = null;
  if (enabled) {
    const [hour, minute] = time.split(':').map((v) => Number(v) || 0);
    const base = new Date();
    base.setSeconds(0, 0);
    base.setHours(hour, minute, 0, 0);
    if (frequency === 'weekly' && dayOfWeek != null) {
      const delta = (dayOfWeek - base.getDay() + 7) % 7 || 7;
      base.setDate(base.getDate() + delta);
    } else if (frequency === 'monthly' && dayOfMonth != null) {
      base.setDate(Math.min(dayOfMonth, 28));
    }
    nextRunAt = new Date(base.getTime() + (frequency === 'weekly' ? 7 * 24 * 3600 * 1000 : frequency === 'monthly' ? 30 * 24 * 3600 * 1000 : 24 * 3600 * 1000));
  }

  const schedule = await sql`
    INSERT INTO libre_auth.backup_schedules (name, type, enabled, frequency, time, day_of_week, day_of_month, schemas, destination, retention_days, status, next_run_at)
    VALUES (${name}, ${type}, ${enabled}, ${frequency}, ${time}, ${dayOfWeek}, ${dayOfMonth}, ${JSON.stringify(schemas)}::jsonb, ${destination}, ${retentionDays}, ${enabled ? 'active' : 'paused'}, ${enabled ? nextRunAt : null})
    RETURNING *
  ` as any[];

  if (enabled) {
    const payload: Record<string, any> = { type, schemas, destination };
    if (type === 'full') payload.db = process.env.PGDATABASE || 'libre_backend';
    await createBackupTask(type, payload, (request as any).user?.sub ?? null);
  }

  return reply.code(201).send({ data: schedule[0] });
});

app.patch('/backups/schedules/:id', async (request: any, reply) => {
  if (!(await requireAdmin(request, reply))) return;
  const id = String(request.params?.id || '');
  const body = request.body || {};
  const sets: string[] = [];
  const values: any[] = [];
  if (body.name !== undefined) { values.push(String(body.name)); sets.push(`name = $${values.length}`); }
  if (body.type !== undefined) { values.push(String(body.type)); sets.push(`type = $${values.length}`); }
  if (body.enabled !== undefined) { values.push(!!body.enabled); sets.push(`enabled = $${values.length}`); }
  if (body.frequency !== undefined) { values.push(String(body.frequency)); sets.push(`frequency = $${values.length}`); }
  if (body.time !== undefined) { values.push(String(body.time)); sets.push(`time = $${values.length}`); }
  if (body.day_of_week !== undefined) { values.push(Number(body.day_of_week)); sets.push(`day_of_week = $${values.length}`); }
  if (body.day_of_month !== undefined) { values.push(Number(body.day_of_month)); sets.push(`day_of_month = $${values.length}`); }
  if (body.schemas !== undefined) { values.push(JSON.stringify(Array.isArray(body.schemas) ? body.schemas.map(String) : [])); sets.push(`schemas = $${values.length}`); }
  if (body.destination !== undefined) { values.push(String(body.destination)); sets.push(`destination = $${values.length}`); }
  if (body.retention_days !== undefined) { values.push(Number(body.retention_days)); sets.push(`retention_days = $${values.length}`); }
  if (!sets.length) return reply.code(400).send({ error: 'Nenhum campo válido informado' });
  values.push(id);
  const updated = await sql.unsafe(
    `UPDATE libre_auth.backup_schedules
     SET ${sets.join(', ')}, updated_at = now()
     WHERE id = $${values.length}
     RETURNING *`,
    values
  ) as any[];
  if (!updated[0]) return reply.code(404).send({ error: 'Schedule não encontrado' });

  if (body.enabled !== undefined) {
    const scheduleType = String(updated[0].type);
    if (updated[0].enabled) {
      const payload: Record<string, any> = { type: scheduleType, schemas: updated[0].schemas, destination: updated[0].destination };
      if (scheduleType === 'full') payload.db = process.env.PGDATABASE || 'libre_backend';
      await createBackupTask(scheduleType, payload, (request as any).user?.sub ?? null);
    } else {
      await sql`UPDATE libre_auth.backup_schedules SET status = 'paused', updated_at = now() WHERE id = ${id}`;
    }
  }

  return { data: updated[0] };
});

// Detalhe do job + logs.
app.get('/backups/:id', async (request: any, reply) => {
  const id = String(request.params?.id || '');
  const [job] = await sql`
    SELECT id, task_id, type, name, status, destination, file_key, size_bytes, sha256, pg_version, error, duration_ms, finished_at, created_at, updated_at
    FROM libre_auth.backup_jobs
    WHERE id = ${id}
  ` as any[];
  if (!job) return reply.code(404).send({ error: 'Backup não encontrado' });
  const logs = (await sql`
    SELECT id, job_id, level, message, created_at
    FROM libre_auth.backup_logs
    WHERE job_id = ${id}
    ORDER BY created_at DESC
    LIMIT 200
  `) as any[];
  return { data: { job, logs } };
});

// Cancelar execução pendente.
app.post('/backups/:id/cancel', async (request: any, reply) => {
  const id = String(request.params?.id || '');
  const [job] = await sql`
    SELECT id, task_id, status FROM libre_auth.backup_jobs WHERE id = ${id}
  ` as any[];
  if (!job) return reply.code(404).send({ error: 'Backup não encontrado' });
  if (job.status === 'pending') {
    await sql`UPDATE libre_auth.tasks SET status = 'cancelled', updated_at = now() WHERE id = ${job.task_id} AND status = 'pending'`;
    await sql`UPDATE libre_auth.backup_jobs SET status = 'cancelled', updated_at = now() WHERE id = ${id}`;
  }
  const [updated] = await sql`
    UPDATE libre_auth.backup_jobs SET status = 'cancelled', updated_at = now() WHERE id = ${id} RETURNING *
  ` as any[];
  return { data: updated };
});

// Excluir arquivo de backup do destino (local ou storage).
app.post('/backups/:id/delete', async (request: any, reply) => {
  if (!(await requireAdmin(request, reply))) return;
  const id = String(request.params?.id || '');
  const [job] = await sql`
    SELECT id, type, destination, file_key FROM libre_auth.backup_jobs WHERE id = ${id}
  ` as any[];
  if (!job) return reply.code(404).send({ error: 'Backup não encontrado' });

  const key = String(job.file_key || '');
  if (key) {
    if (job.destination === 'minio' || job.destination === 's3') {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
      } catch {
        /* best-effort */
      }
    } else {
      try {
        const { rm } = await import('node:fs/promises');
        await rm(`/backups/${key}`, { force: true });
      } catch {
        /* best-effort */
      }
    }
  }
  const [updated] = await sql`
    UPDATE libre_auth.backup_jobs SET status = 'deleted', updated_at = now() WHERE id = ${id} RETURNING *
  ` as any[];
  return { data: updated };
});

// Download do arquivo de backup (stream do storage/local).
app.get('/backups/:id/download', async (request: any, reply) => {
  const id = String(request.params?.id || '');
  const [job] = await sql`
    SELECT id, type, destination, file_key, size_bytes FROM libre_auth.backup_jobs WHERE id = ${id}
  ` as any[];
  if (!job) return reply.code(404).send({ error: 'Backup não encontrado' });
  const key = String(job.file_key || '');
  if (!key) return reply.code(400).send({ error: 'Backup sem arquivo associado' });

  if (job.destination === 'minio' || job.destination === 's3') {
    const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    reply.type('application/octet-stream');
    return reply.send(obj.Body);
  }

  const { createReadStream } = await import('node:fs');
  const stream = createReadStream(`/backups/${key}`);
  reply.type('application/octet-stream');
  return reply.send(stream);
});

// Criar restore (full / schema / files) → task na fila.
app.post('/backups/:id/restore', async (request: any, reply) => {
  if (!(await requireAdmin(request, reply))) return;
  const id = String(request.params?.id || '');
  const [job] = await sql`
    SELECT id, type, name, status, destination, file_key FROM libre_auth.backup_jobs WHERE id = ${id}
  ` as any[];
  if (!job) return reply.code(404).send({ error: 'Backup não encontrado' });

  const body = request.body || {};
  const restoreType = String(body.type || `restore_${job.type || 'full'}`);
  if (!['restore_full', 'restore_schema', 'restore_files'].includes(restoreType)) {
    return reply.code(400).send({ error: 'Tipo de restore inválido' });
  }

  const payload: Record<string, any> = {
    job_id: job.id,
    source_job_id: job.id,
    type: restoreType,
    destination: job.destination,
    file_key: job.file_key,
  };
  if (body.target_db) payload.target_db = String(body.target_db);
  if (body.schema) payload.schema = String(body.schema);
  if (body.object_key) payload.object_key = String(body.object_key);

  const task = await createBackupTask('restore', payload, (request as any).user?.sub ?? null);
  const [created] = await sql`
    INSERT INTO libre_auth.backup_jobs (task_id, type, name, status, destination, run_at, context_user_id, error)
    VALUES (${task.id}, ${restoreType}, ${String(job.name)}, 'pending', ${job.destination || 'local'}, now(), ${(request as any).user?.sub ?? null}, NULL)
    RETURNING *
  ` as any[];

  return reply.code(201).send({ data: { job: created, task } });
});

// ============================================================
// INICIALIZAÇÃO DO SERVIDOR
// O listen precisa ocorrer DEPOIS de todas as rotas registradas;
// Fastify v5 lança FST_ERR_INSTANCE_ALREADY_LISTENING caso contrário.
// ============================================================
try {
  await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`✅ Admin API rodando na porta ${PORT}`);
} catch (err) {
  console.error('Erro ao iniciar Admin API:', err);
  process.exit(1);
}