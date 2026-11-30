// Livre Backend — © 2026 Anderson · https://zeroboot.com.br
//
// Worker de tarefas (Fase 5): consome tarefas pendentes do PostgreSQL
// usando `FOR UPDATE SKIP LOCKED` (sem Redis, sem broker externo).

import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createWriteStream, createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { S3Client, ListObjectsV2Command, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import postgres from 'postgres';
import pino from 'pino';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: ['*.payload', '*.password', '*.token', '*.secret', '*.api_key'],
    censor: '[REDACTED]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

const qident = (id: string) => '"' + String(id).replace(/"/g, '""') + '"';
const execAsync = promisify(exec);
const DATABASE_URL = process.env.DATABASE_URL || '';
const POLL_INTERVAL_MS = Number(process.env.WORKER_POLL_INTERVAL_MS || 5000);
const MAX_ATTEMPTS = 3;

// ── Configuração de backup ────────────────────────────────────────────
const BACKUP_DIR = process.env.BACKUP_DIR || '/backups';
const PGHOST = process.env.PGHOST || '127.0.0.1';
const PGPORT = process.env.PGPORT || '5432';
const PGUSER = process.env.PGUSER || 'libre_admin';
const PGPASSWORD = process.env.PGPASSWORD || '';
const PGDATABASE = process.env.PGDATABASE || 'libre_backend';
const MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || 'http://minio:9000';
const MINIO_REGION = process.env.MINIO_REGION || 'us-east-1';
const MINIO_BUCKET = process.env.MINIO_BUCKET || 'livre-files';
const S3 = new S3Client({
  region: MINIO_REGION,
  endpoint: MINIO_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ROOT_USER || '',
    secretAccessKey: process.env.MINIO_ROOT_PASSWORD || '',
  },
});
const pgEnv = {
  ...process.env,
  PGHOST,
  PGPORT: PGPORT as string,
  PGUSER,
  PGPASSWORD,
  PGDATABASE,
};

export type TaskRow = {
  id: string;
  project_id: string | null;
  name: string;
  payload: any;
  context_user_id: string | null;
  context_tenant_id: string | null;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  run_at: Date;
  locked_until: Date | null;
};

export async function executeTask(task: TaskRow): Promise<{ ok: boolean; skipped?: boolean; rows?: any[]; info?: any }> {
  const db = postgres(DATABASE_URL, { max: 2, idle_timeout: 30, connect_timeout: 10 });

  const result = await db.begin(async (tx: any) => {
    const [updated] = (await tx`
      UPDATE libre_auth.tasks
      SET status = 'running', updated_at = now()
      WHERE id = ${task.id} AND status = 'pending' AND run_at <= now()
      RETURNING id
    `) as any[];
    if (!updated) return { ok: true, skipped: true };

    let outcome: { ok: boolean; skipped?: boolean; rows?: any[]; info?: any };

    if (task.name === 'backup_full' || task.name === 'backup_schema' || task.name === 'backup_files') {
      outcome = await runBackupTask(tx, task);
    } else if (task.name === 'backup_restore') {
      outcome = await runRestoreTask(tx, task);
    } else {
      const [project] = (await tx`
        SELECT schema_name FROM libre_auth.projects WHERE id = ${task.project_id}
      `) as any[];
      const schema = (project as any)?.schema_name;
      if (!schema) throw new Error(`Projeto sem schema: ${task.project_id}`);

      const rows = (await tx.unsafe(
        `SELECT * FROM ${qident(schema)}.${qident(task.name)}($1::jsonb)`,
        [JSON.stringify(task.payload ?? {})]
      )) as any[];

      outcome = { ok: true, rows };
    }

    await tx`
      UPDATE libre_auth.tasks
      SET status = 'completed', attempts = ${task.attempts + 1},
          last_error = NULL, updated_at = now()
      WHERE id = ${task.id} AND status = 'running'
    `;

    return { ok: true, skipped: outcome.skipped, rows: outcome.rows, info: outcome.info };
  });

  await db.end();
  if ((result as any)?.skipped) return { ok: true, skipped: true };
  return { ok: true, rows: (result as any)?.rows, info: (result as any)?.info };
}

// ============================================================
// Handler: backup (full / schema / files)
// ============================================================

async function runBackupTask(tx: any, task: TaskRow): Promise<{ ok: boolean; skipped?: boolean; rows?: any[]; info?: any }> {
  const payload = task.payload ?? {};
  const taskType = task.name.replace(/^backup_/, '');
  const jobId = typeof payload.job_id === 'string' && payload.job_id ? payload.job_id : task.id;

  await tx`
    UPDATE libre_auth.backup_jobs
    SET status = 'running', started_at = now(), updated_at = now()
    WHERE id = ${jobId} AND status = 'pending'
  `;

  try {
    const info = await performBackup(task, taskType, payload, tx, jobId);
    await tx`
      UPDATE libre_auth.backup_jobs
      SET status = 'completed', finished_at = now(), duration_ms = GREATEST(EXTRACT(EPOCH FROM (now() - started_at))::int, 0),
          size_bytes = ${info?.size_bytes ?? null}, sha256 = ${info?.sha256 ?? null},
          file_key = ${info?.file_key ?? null}, pg_version = ${info?.pg_version ?? null},
          updated_at = now()
      WHERE id = ${jobId}
    `;
    const retentionRows = (await tx`SELECT retention_days FROM libre_auth.backup_configurations WHERE id = 1`) as any[];
    const retentionDays = Number(retentionRows?.[0]?.retention_days ?? 7);
    if (retentionDays > 0) {
      await purgeExpiredBackups(tx, retentionDays);
    }
    return { ok: true, info };
  } catch (err: any) {
    const message = String(err?.message || err);
    await tx`
      UPDATE libre_auth.backup_jobs
      SET status = 'failed', error = ${message}, finished_at = now(), updated_at = now()
      WHERE id = ${jobId}
    `;
    throw err;
  }
}

// Retenção: remove jobs de backup concluídos além do período configurado.
async function purgeExpiredBackups(tx: any, retentionDays: number): Promise<void> {
  if (!retentionDays || retentionDays <= 0) return;
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const oldJobs = (await tx`
    SELECT id, destination, file_key FROM libre_auth.backup_jobs
    WHERE status = 'completed' AND finished_at IS NOT NULL AND finished_at < ${cutoff}
  `) as any[];
  for (const job of oldJobs) {
    const jobId = String(job.id);
    const key = String(job.file_key || '');
    try {
      if (key) {
        if (job.destination === 'minio' || job.destination === 's3') {
          const bucket = String((job as any).bucket || MINIO_BUCKET);
          await S3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
        } else {
          try {
            const { rm } = await import('node:fs/promises');
            await rm(path.join(BACKUP_DIR, key), { force: true });
          } catch {
            /* best-effort */
          }
        }
      }
      await tx`DELETE FROM libre_auth.backup_files WHERE job_id = ${jobId}`;
      await tx`DELETE FROM libre_auth.backup_jobs WHERE id = ${jobId}`;
    } catch (err: any) {
      logger.warn({ msg: 'Falha ao aplicar retenção', jobId, error: String(err?.message || err) });
    }
  }
}

async function performBackup(task: TaskRow, taskType: string, payload: Record<string, any>, tx: any, jobId: string): Promise<any> {
  if (taskType === 'files') {
    const bucket = String(payload.bucket || MINIO_BUCKET);
    const prefix = String(payload.prefix || '');
    const list = await S3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
    const objects = ((list.Contents as any[]) || []).filter((o) => o.key && !o.key.endsWith('/'));

    const infos: any[] = [];
    for (const o of objects) {
      const dest = path.join(BACKUP_DIR, 'files', o.key);
      await mkdir(path.dirname(dest), { recursive: true });
      const obj = await S3.send(new GetObjectCommand({ Bucket: bucket, Key: o.key }));
      const out = createWriteStream(dest);
      await pipeline(obj.Body as any, out);
      const sha256 = await sha256File(dest);
      const sizeBytes = (await stat(dest)).size;
      await tx`
        INSERT INTO libre_auth.backup_files (job_id, bucket, object_key, size_bytes, sha256)
        VALUES (${jobId}, ${bucket}, ${o.key}, ${sizeBytes}, ${sha256})
      `;
      infos.push({ bucket, object_key: o.key, size_bytes: sizeBytes, sha256 });
    }

    const sizeBytes = infos.reduce((acc, i) => acc + (i.size_bytes || 0), 0);
    const fileKey = infos.length ? `files/${prefix}/${infos[0].object_key}`.replace(/\/files\/$/, 'files') : null;
    return { type: 'files', size_bytes: sizeBytes, file_key: fileKey, info: infos };
  }

  const stamp = new Date();
  const ymd = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}_${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}${String(stamp.getSeconds()).padStart(2, '0')}`;
  const files: any[] = [];
  const schemas: string[] = Array.isArray(payload.schemas) && payload.schemas.length
    ? payload.schemas.map((s: any) => String(s))
    : taskType === 'schema'
      ? [String(payload.schemas?.[0] || payload.schema || '')]
      : [String(payload.db || PGDATABASE)];

  for (const schema of schemas) {
    const fileName = `${taskType}_${ymd}.dump`;
    const file = path.join(BACKUP_DIR, fileName);

    const args =
      taskType === 'schema'
        ? [`-Fc`, `-n "${schema}"`, `-d ${PGDATABASE}`]
        : ['-Fc', `-d ${schema}`];
    await execAsync(`pg_dump ${args.join(' ')} -f ${file}`, { env: pgEnv, maxBuffer: 1024 * 1024 * 1024 });

    const sha256 = await sha256File(file);
    const sizeBytes = (await stat(file)).size;
    const pgVersionRows = (await tx`SELECT pg_version() AS v`) as any[];
    const version = pgVersionRows?.[0]?.v ?? null;
    files.push({ type: taskType, file_name: fileName, size_bytes: sizeBytes, sha256, pg_version: version, file: file });
  }

  const last = files[files.length - 1];
  return {
    type: taskType,
    size_bytes: files.reduce((acc, f) => acc + (f.size_bytes || 0), 0),
    sha256: last?.sha256 ?? null,
    file_key: last?.file_name ?? null,
    pg_version: last?.pg_version ?? null,
  };
}

async function sha256File(file: string): Promise<string> {
  const buf = await readFile(file);
  return createHash('sha256').update(buf).digest('hex');
}

async function logJob(jobId: string, level: string, message: string, tx: any) {
  await tx`
    INSERT INTO libre_auth.backup_logs (job_id, level, message)
    VALUES (${jobId}, ${level}, ${message})
  `;
}

// ============================================================
// Handler: restore (full / schema / files)
// ============================================================

async function runRestoreTask(tx: any, task: TaskRow): Promise<{ ok: boolean; skipped?: boolean; rows?: any[]; info?: any }> {
  const payload = task.payload ?? {};
  const sourceJobId = typeof payload.source_job_id === 'string' && payload.source_job_id ? payload.source_job_id : task.id;
  const [jobRow] = (await tx`
    SELECT id FROM libre_auth.backup_jobs WHERE task_id = ${task.id} ORDER BY created_at DESC LIMIT 1
  `) as any[];
  const jobId = String(jobRow?.id || task.id);
  const taskType = String(payload.type || 'restore_full');

  await tx`
    UPDATE libre_auth.backup_jobs
    SET status = 'running', started_at = now(), updated_at = now()
    WHERE id = ${jobId} AND status = 'pending'
  `;

  try {
    const info = await performRestore(taskType, task, payload, tx, jobId);
    await tx`
      UPDATE libre_auth.backup_jobs
      SET status = 'completed', finished_at = now(), duration_ms = GREATEST(EXTRACT(EPOCH FROM (now() - started_at))::int, 0),
          error = NULL, updated_at = now()
      WHERE id = ${jobId}
    `;
    return { ok: true, info };
  } catch (err: any) {
    const message = String(err?.message || err);
    await tx`
      UPDATE libre_auth.backup_jobs
      SET status = 'failed', error = ${message}, finished_at = now(), updated_at = now()
      WHERE id = ${jobId}
    `;
    throw err;
  }
}

async function performRestore(taskType: string, task: TaskRow, payload: Record<string, any>, tx: any, jobId: string): Promise<any> {
  const sourceFileKey = String(payload.file_key || '');
  const sourceJobId = typeof payload.source_job_id === 'string' && payload.source_job_id ? payload.source_job_id : null;

  if (taskType === 'restore_files') {
    const bucket = String(payload.bucket || MINIO_BUCKET);
    const sourceKey = String(payload.object_key || sourceFileKey);
    const destPrefix = String(payload.dest_prefix || 'restored/');
    const dest = path.join(BACKUP_DIR, 'files', destPrefix, path.basename(sourceKey));
    await mkdir(path.dirname(dest), { recursive: true });
    const src = await S3.send(new GetObjectCommand({ Bucket: bucket, Key: sourceKey }));
    const out = createWriteStream(dest);
    await pipeline(src.Body as any, out);
    const put = await S3.send(new PutObjectCommand({ Bucket: bucket, Key: `${destPrefix}${path.basename(sourceKey)}`, Body: createReadStream(dest) }));
    return { type: 'restore_files', object_key: `${destPrefix}${path.basename(sourceKey)}` };
  }

  const targetDb = String(payload.target_db || '');
  const db = targetDb || (await createRestoreDatabase(task.id));

  // Safety net: cria dump da base atual antes de qualquer restore destrutivo.
  const safetyDb = String(payload.db || PGDATABASE);
  const safetyFile = path.join(BACKUP_DIR, `pre_restore_${jobId}_${Date.now()}.dump`);
  const safetyArgs = taskType === 'restore_schema'
    ? [`-Fc`, `-n "${String(payload.schema || '')}"`, `-d ${safetyDb}`]
    : [`-Fc`, `-d ${safetyDb}`];
  await execAsync(`pg_dump ${safetyArgs.join(' ')} -f ${safetyFile}`, { env: pgEnv, maxBuffer: 1024 * 1024 * 1024 });
  await logJob(jobId, 'info', `Safety backup criado antes do restore: ${path.basename(safetyFile)}`, tx);

  if (taskType === 'restore_full') {
    const file = path.join(BACKUP_DIR, path.basename(sourceFileKey));
    await execAsync(`pg_restore -Fc -d ${db} ${file}`, { env: pgEnv, maxBuffer: 1024 * 1024 * 1024 });
    return { type: 'restore_full', target_db: db };
  }

  if (taskType === 'restore_schema') {
    const schema = String(payload.schema || '');
    const file = path.join(BACKUP_DIR, path.basename(sourceFileKey));
    await execAsync(`pg_restore -Fc -n "${schema}" -d ${db} ${file}`, { env: pgEnv, maxBuffer: 1024 * 1024 * 1024 });
    return { type: 'restore_schema', target_db: db, schema };
  }

  throw new Error(`Tipo de restore não suportado: ${taskType}`);
}

// CREATE DATABASE não pode ocorrer dentro de transação: usa conexão própria.
async function createRestoreDatabase(suffix: string): Promise<string> {
  const client = postgres(DATABASE_URL, { max: 2, idle_timeout: 30, connect_timeout: 10 });
  const dbName = `restore_${String(suffix).replace(/[^a-zA-Z0-9_]/g, '')}_${Math.random().toString(36).slice(2, 8)}`;
  await client.unsafe(`CREATE DATABASE ${dbName}`);
  await client.end();
  return dbName;
}

export async function runWorker() {
  const db = postgres(DATABASE_URL, { max: 5, idle_timeout: 30, connect_timeout: 10 });

  logger.info({ msg: 'Worker iniciado', pollIntervalMs: POLL_INTERVAL_MS });

  while (true) {
    try {
      const tasks = (await db`
        SELECT id, project_id, name, payload, context_user_id, context_tenant_id,
               status, attempts, max_attempts, last_error, run_at, locked_until
        FROM libre_auth.tasks
        WHERE status = 'pending' AND run_at <= now()
        ORDER BY run_at ASC
        LIMIT 5
        FOR UPDATE SKIP LOCKED
      `) as TaskRow[];

      if (tasks.length > 0) {
        logger.debug({ msg: 'Tarefas encontradas', count: tasks.length });
      }

      for (const task of tasks) {
        try {
          const res = await executeTask(task);
          if ((res as any)?.skipped) continue;
          logger.info({ msg: 'Tarefa executada', taskId: task.id, taskName: task.name });
        } catch (err: any) {
          // Retry com backoff simples (quadrático).
          const attempts = task.attempts + 1;
          const backoffSec = attempts * attempts;
          const status = attempts < (task.max_attempts || MAX_ATTEMPTS) ? 'pending' : 'failed';
          await db`
            UPDATE libre_auth.tasks
            SET status = ${status}, attempts = ${attempts},
                last_error = ${String(err?.message || err)},
                run_at = now() + (${backoffSec} * interval '1 second'),
                updated_at = now()
            WHERE id = ${task.id}
          `;
          logger.warn({ msg: 'Tarefa falhou, agendando retry', taskId: task.id, taskName: task.name, attempt: attempts, nextRunInSec: backoffSec, error: err?.message });
        }
      }
    } catch (err) {
      logger.error({ msg: 'Erro no loop do worker', error: String(err) });
    }

    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

export function startWorker() {
  void runWorker();
  return { ok: true };
}

if (process.env.WORKER_AUTO_START === '1') {
  startWorker();
}
