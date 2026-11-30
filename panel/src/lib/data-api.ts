import { apiFetch } from './api-client';
import { publicEnv } from './public-env';

export interface DataTable {
  name: string;
  columns: number;
  entries: number;
}

export interface DataColumn {
  name: string;
  type: string;
  required: boolean;
  default_value: string | null;
  primary: boolean;
  unique: boolean;
  references?: string | null;
  logical_type?: string | null;
}

export interface DataRow {
  [key: string]: any;
}

export interface RowsResponse {
  rows: DataRow[];
  total: number;
  columns: string[];
  limit: number;
  offset: number;
}

export async function fetchTables(): Promise<DataTable[]> {
  const data = await apiFetch('/schema');
  return data.tables ?? [];
}

export async function fetchColumns(table: string): Promise<DataColumn[]> {
  if (!table) return [];
  const data = await apiFetch(`/schema/${encodeURIComponent(table)}/columns`);
  return data.columns ?? [];
}

export async function fetchRows(
  table: string,
  opts: { limit?: number; offset?: number; search?: string; column?: string } = {}
): Promise<RowsResponse> {
  const qs = new URLSearchParams();
  if (opts.limit != null) qs.set('limit', String(opts.limit));
  if (opts.offset != null) qs.set('offset', String(opts.offset));
  if (opts.search) qs.set('search', opts.search);
  if (opts.column) qs.set('column', opts.column);
  return apiFetch(`/data/${encodeURIComponent(table)}?${qs.toString()}`);
}

export async function insertRow(table: string, values: Record<string, any>) {
  return apiFetch(`/data/${encodeURIComponent(table)}`, {
    method: 'POST',
    body: JSON.stringify(values),
  });
}

export async function updateRow(table: string, id: string, values: Record<string, any>) {
  return apiFetch(`/data/${encodeURIComponent(table)}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(values),
  });
}

export async function deleteRows(table: string, ids: string[]) {
  return apiFetch(`/data/${encodeURIComponent(table)}`, {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  });
}

export async function createTable(name: string) {
  return apiFetch('/schema', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export async function deleteTable(name: string) {
  return apiFetch(`/schema/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  });
}

export async function addColumn(
  table: string,
  values: { name: string; type: string; required?: boolean; unique?: boolean; references?: string }
) {
  return apiFetch(`/schema/${encodeURIComponent(table)}/columns`, {
    method: 'POST',
    body: JSON.stringify(values),
  });
}

export async function deleteColumn(table: string, column: string) {
  return apiFetch(
    `/schema/${encodeURIComponent(table)}/columns/${encodeURIComponent(column)}`,
    { method: 'DELETE' }
  );
}

export async function setColumnLogicalType(
  table: string,
  column: string,
  logicalType: string
) {
  return apiFetch(
    `/schema/${encodeURIComponent(table)}/columns/${encodeURIComponent(column)}`,
    { method: 'PATCH', body: JSON.stringify({ logical_type: logicalType }) }
  );
}

// Human-friendly type label (Bubble style)
export function fieldTypeLabel(type: string): string {
  const t = (type || '').toLowerCase();
  if (t.startsWith('uuid')) return 'UUID';
  if (t.startsWith('character varying') || t === 'text' || t.startsWith('varchar')) return 'Text';
  if (t.startsWith('timestamp') || t.startsWith('date') || t.startsWith('time')) return 'Date';
  if (t.startsWith('numeric') || t.startsWith('integer') || t.startsWith('bigint') || t.startsWith('smallint') || t.startsWith('real') || t.startsWith('double')) return 'Number';
  if (t.startsWith('bool')) return 'Boolean';
  if (t.startsWith('json')) return 'JSON';
  if (t === 'file') return 'File';
  return type;
}

// Rótulo do campo priorizando o tipo lógico (ex.: "file" gravado como text).
export function columnTypeLabel(col: { type: string; logical_type?: string | null }): string {
  const logical = (col.logical_type || '').toLowerCase();
  const map: Record<string, string> = {
    text: 'Text',
    number: 'Number',
    boolean: 'Boolean',
    date: 'Date',
    timestamp: 'Date',
    json: 'JSON',
    uuid: 'UUID',
    file: 'File',
  };
  if (logical && map[logical]) return map[logical];
  return fieldTypeLabel(col.type);
}

export function defaultLabel(defaultValue: string | null): string {
  if (!defaultValue) return '-';
  const d = defaultValue.toLowerCase();
  if (d.includes('uuid_generate') || d.includes('gen_random_uuid')) return 'Auto';
  if (d.includes('now()') || d.includes('current_timestamp')) return 'Now';
  if (d === 'true' || d === 'false') return defaultValue;
  if (d.startsWith("'")) return d.replace(/^'|'$/g, '');
  return defaultValue.length > 24 ? defaultValue.slice(0, 24) + '…' : defaultValue;
}

// ============================================================
// Option sets
// ============================================================
export interface OptionSetOption {
  id: string;
  option_set_id: string;
  display: string;
  sort_order: number;
  metadata?: Record<string, any>;
}

export interface OptionSet {
  id: string;
  name: string;
  label?: string | null;
  description?: string | null;
  created_at?: string;
  updated_at?: string;
  options: OptionSetOption[];
}

export async function fetchOptionSets(): Promise<OptionSet[]> {
  const data = await apiFetch('/option-sets');
  return data.optionSets ?? [];
}

export async function createOptionSet(name: string, label?: string): Promise<OptionSet> {
  const data = await apiFetch('/option-sets', {
    method: 'POST',
    body: JSON.stringify({ name, label }),
  });
  return data.optionSet as OptionSet;
}

export async function updateOptionSet(
  id: string,
  values: { name?: string; label?: string | null; description?: string | null }
): Promise<OptionSet> {
  const data = await apiFetch(`/option-sets/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(values),
  });
  return data.optionSet as OptionSet;
}

export async function deleteOptionSet(id: string) {
  return apiFetch(`/option-sets/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function createOption(
  setId: string,
  display: string,
  metadata?: Record<string, any>
): Promise<OptionSetOption> {
  const data = await apiFetch(`/option-sets/${encodeURIComponent(setId)}/options`, {
    method: 'POST',
    body: JSON.stringify({ display, metadata }),
  });
  return data.option as OptionSetOption;
}

export async function updateOption(
  setId: string,
  optionId: string,
  values: { display?: string; metadata?: Record<string, any> }
): Promise<OptionSetOption> {
  const data = await apiFetch(
    `/option-sets/${encodeURIComponent(setId)}/options/${encodeURIComponent(optionId)}`,
    { method: 'PATCH', body: JSON.stringify(values) }
  );
  return data.option as OptionSetOption;
}

export async function deleteOption(setId: string, optionId: string) {
  return apiFetch(
    `/option-sets/${encodeURIComponent(setId)}/options/${encodeURIComponent(optionId)}`,
    { method: 'DELETE' }
  );
}

// ============================================================
// SQL migrations
// ============================================================
export interface SqlMigration {
  id: string;
  project_id?: string;
  filename: string;
  checksum: string;
  status: 'running' | 'success' | 'error';
  statements: number;
  duration_ms: number | null;
  error: string | null;
  executed_at: string | null;
  created_at: string;
  sql_text?: string;
}

export async function fetchMigrations(): Promise<SqlMigration[]> {
  const data = await apiFetch('/migrations');
  return data.migrations ?? [];
}

export async function runSqlMigration(
  filename: string,
  sqlText: string,
  force = false
): Promise<SqlMigration> {
  const data = await apiFetch('/migrations', {
    method: 'POST',
    body: JSON.stringify({ filename, sql: sqlText, force }),
  });
  return data.migration as SqlMigration;
}

export async function fetchMigration(id: string): Promise<SqlMigration> {
  const data = await apiFetch(`/migrations/${encodeURIComponent(id)}`);
  return data.migration as SqlMigration;
}

export async function retryMigration(id: string): Promise<SqlMigration> {
  const data = await apiFetch(`/migrations/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
  });
  return data.migration as SqlMigration;
}

export async function deleteMigration(id: string) {
  return apiFetch(`/migrations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Gera o dump DDL do schema do projeto (para baixar como .sql). */
export async function exportProjectSchema(): Promise<{ filename: string; sql: string }> {
  const data = await apiFetch('/migrations/export');
  return { filename: data.filename, sql: data.sql };
}

/** Apaga todos os data types/dados do projeto e recria apenas a estrutura nativa. */
export async function resetProjectSchema(password: string): Promise<{ schema: string }> {
  const data = await apiFetch('/schema/reset', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  return { schema: data.schema };
}

// ============================================================
// File manager
// ============================================================
export interface StoredFile {
  id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  status: string;
  is_private: boolean;
  attached_table: string | null;
  attached_id: string | null;
  uploaded_by: string | null;
  created_at: string;
}

function apiBase() {
  return publicEnv('API_URL');
}

function authHeader(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const token = localStorage.getItem('access_token');
  const projectId = localStorage.getItem('livre_project_id');
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(projectId ? { 'X-Project-Id': projectId } : {}),
  };
}

export async function fetchFiles(
  opts: {
    limit?: number;
    offset?: number;
    search?: string;
    exact?: boolean;
    type?: string;
    privateOnly?: boolean;
  } = {}
): Promise<{ files: StoredFile[]; total: number; limit: number; offset: number }> {
  const qs = new URLSearchParams();
  if (opts.limit != null) qs.set('limit', String(opts.limit));
  if (opts.offset != null) qs.set('offset', String(opts.offset));
  if (opts.search) qs.set('search', opts.search);
  if (opts.exact) qs.set('exact', 'true');
  if (opts.type && opts.type !== 'all') qs.set('type', opts.type);
  if (opts.privateOnly) qs.set('private', 'true');
  const data = await apiFetch(`/files?${qs.toString()}`);
  return {
    files: data.files ?? [],
    total: data.total ?? 0,
    limit: data.limit ?? opts.limit ?? 50,
    offset: data.offset ?? opts.offset ?? 0,
  };
}

export async function uploadFile(
  file: File,
  opts: { isPrivate?: boolean; attachedTable?: string; attachedId?: string } = {}
): Promise<StoredFile> {
  const form = new FormData();
  form.append('file', file);
  form.append('is_private', opts.isPrivate === false ? 'false' : 'true');
  if (opts.attachedTable) form.append('attached_table', opts.attachedTable);
  if (opts.attachedId) form.append('attached_id', opts.attachedId);

  const res = await fetch(`${apiBase()}/files`, {
    method: 'POST',
    headers: authHeader(),
    body: form,
  });

  if (res.status === 401) {
    localStorage.removeItem('access_token');
    window.location.href = '/admin/login';
    throw new Error('Sessão expirada');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Falha no upload');
  return data.file as StoredFile;
}

export async function deleteFiles(ids: string[]) {
  return apiFetch('/files', {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  });
}

/** URL pública e permanente do arquivo (funciona em <img src> e compartilhamento). */
export function publicFileUrl(id: string) {
  return `${apiBase()}/public/files/${encodeURIComponent(id)}`;
}

/** Alterna a visibilidade pública/privada de um arquivo. */
export async function toggleFileVisibility(id: string): Promise<{ is_private: boolean }> {
  const data = await apiFetch(`/files/${encodeURIComponent(id)}/visibility`, {
    method: 'PATCH',
  });
  return { is_private: data.file?.is_private ?? true };
}

export async function downloadFile(id: string, fileName: string) {
  const res = await fetch(`${apiBase()}/files/${encodeURIComponent(id)}/download`, {
    headers: authHeader(),
  });

  if (res.status === 401) {
    localStorage.removeItem('access_token');
    window.location.href = '/admin/login';
    throw new Error('Sessão expirada');
  }
  if (!res.ok) throw new Error('Falha ao baixar o arquivo');

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

// ============================================================
// API pública (Data API + tokens)
// ============================================================
export interface ApiSettings {
  data_api_enabled: boolean;
  workflow_api_enabled: boolean;
  workflow_root_url: string | null;
  use_display_instead_of_id: boolean;
  hide_swagger: boolean;
  updated_at?: string;
}

export interface ApiToken {
  id: string;
  name: string;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked: boolean;
}

export interface ApiSettingsResponse {
  settings: ApiSettings;
  exposedTables: string[];
  tokens: ApiToken[];
}

export function publicApiBase() {
  return `${apiBase()}/public`;
}

export async function fetchApiSettings(): Promise<ApiSettingsResponse> {
  return apiFetch('/api-settings');
}

export async function updateApiSettings(
  values: Partial<ApiSettings>
): Promise<ApiSettings> {
  const data = await apiFetch('/api-settings', {
    method: 'PATCH',
    body: JSON.stringify(values),
  });
  return data.settings as ApiSettings;
}

export async function setExposedTables(tables: string[]): Promise<string[]> {
  const data = await apiFetch('/api-settings/tables', {
    method: 'PUT',
    body: JSON.stringify({ tables }),
  });
  return data.exposedTables ?? [];
}

// ============================================================
// RPC (allowlist de funções expostas na API pública)
// ============================================================
export interface RpcFunction {
  name: string;
  args: string;
  returns: string;
  security_definer: boolean;
  arg_count: number;
  /** Elegível para RPC: não é SECURITY DEFINER e recebe 1 argumento. */
  eligible: boolean;
  /** Já está liberada para execução via API. */
  allowed: boolean;
}

export interface RpcFunctionsResponse {
  allowed: string[];
  functions: RpcFunction[];
}

export async function fetchRpcFunctions(): Promise<RpcFunctionsResponse> {
  return apiFetch('/rpc-functions');
}

export async function allowRpcFunction(name: string): Promise<void> {
  await apiFetch(`/rpc-functions/${encodeURIComponent(name)}`, { method: 'POST' });
}

export async function revokeRpcFunction(name: string): Promise<void> {
  await apiFetch(`/rpc-functions/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export async function createApiToken(
  name: string
): Promise<{ token: string; apiToken: ApiToken }> {
  return apiFetch('/api-tokens', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export async function revokeApiToken(id: string) {
  return apiFetch(`/api-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ============================================================
// RLS (privacidade por linha)
// ============================================================
export interface RlsRule {
  id: string;
  table_name: string;
  field: string;
  operator: string;
  value: string | null;
  created_at: string;
}

export async function fetchRls(): Promise<{
  rules: RlsRule[];
  rlsEnabled: Record<string, boolean>;
}> {
  return apiFetch('/rls');
}

export async function createRlsRule(values: {
  table_name: string;
  field: string;
  operator: string;
  value: string | null;
}): Promise<{ rule: RlsRule }> {
  return apiFetch('/rls', {
    method: 'POST',
    body: JSON.stringify(values),
  });
}

export async function deleteRlsRule(id: string) {
  return apiFetch(`/rls/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function makeTablePublic(table: string) {
  return apiFetch(`/rls/${encodeURIComponent(table)}/public`, { method: 'POST' });
}

// ============================================================
// Email settings
// ============================================================
export interface EmailSettingsData {
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  /** Senha em claro — usada apenas em requisições (nunca vem do GET). */
  smtp_password?: string;
  /** Indica se há senha salva no backend; a senha real nunca é retornada. */
  smtp_password_configured?: boolean;
  from_name: string;
  from_email: string;
  encryption: string;
}

export async function fetchEmailSettings(): Promise<{ settings: EmailSettingsData | null }> {
  return apiFetch('/email-settings');
}

export async function updateEmailSettings(
  data: Partial<EmailSettingsData>
): Promise<{ settings: EmailSettingsData }> {
  return apiFetch('/email-settings', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function testEmailSettings(
  data: EmailSettingsData & { to: string }
): Promise<{ ok: boolean; message: string }> {
  return apiFetch('/email-settings/test', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function fetchProjectEmailSettings(): Promise<{ settings: EmailSettingsData | null }> {
  return apiFetch('/email-settings/project');
}

export async function updateProjectEmailSettings(
  data: Partial<EmailSettingsData>
): Promise<{ settings: EmailSettingsData }> {
  return apiFetch('/email-settings/project', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function testProjectEmailSettings(
  to: string
): Promise<{ ok: boolean; message: string }> {
  return apiFetch('/email-settings/project/test', {
    method: 'POST',
    body: JSON.stringify({ to }),
  });
}

// ============================================================
// Backups
// ============================================================
export interface BackupJob {
  id: string;
  task_id?: string | null;
  type: string;
  name: string;
  status: string;
  destination?: string | null;
  file_key?: string | null;
  size_bytes?: number | null;
  sha256?: string | null;
  pg_version?: string | null;
  error?: string | null;
  duration_ms?: number | null;
  finished_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BackupDashboard {
  jobs: {
    total: number;
    completed: number;
    failed: number;
    running: number;
    cancelled: number;
  };
  lastBackup: BackupJob | null;
  nextSchedule: any | null;
  storage: {
    destination: string;
    retention_days: number;
    encryption_enabled: boolean;
    used_bytes: number;
    capacity_bytes: number;
  };
}

export async function fetchBackupDashboard(): Promise<BackupDashboard> {
  const data = await apiFetch('/backups/dashboard');
  const fallbackStorage = { destination: 'local', retention_days: 7, encryption_enabled: false, used_bytes: 0, capacity_bytes: 0 };
  return {
    jobs: data.jobs ?? { total: 0, completed: 0, failed: 0, running: 0, cancelled: 0 },
    lastBackup: data.lastBackup ?? null,
    nextSchedule: data.nextSchedule ?? null,
    storage: data.storage ?? fallbackStorage,
  };
}

export interface BackupJobList {
  jobs: BackupJob[];
  total: number;
  limit: number;
  offset: number;
}

export async function fetchBackupJobs(opts?: { status?: string; type?: string }): Promise<BackupJobList> {
  const qs = new URLSearchParams();
  if (opts?.status) qs.set('status', opts.status);
  if (opts?.type) qs.set('type', opts.type);
  const query = qs.toString();
  const data = await apiFetch(`/backups${query ? `?${query}` : ''}`);
  return {
    jobs: data.jobs ?? [],
    total: data.total ?? 0,
    limit: data.limit ?? 50,
    offset: data.offset ?? 0,
  };
}

export async function fetchBackupJob(id: string): Promise<{ job: BackupJob; logs: any[] }> {
  const data = await apiFetch(`/backups/${encodeURIComponent(id)}`);
  return { job: data.job, logs: data.logs ?? [] };
}

export async function createBackupJob(data: {
  type: 'full' | 'schema' | 'files';
  schemas?: string[];
  db?: string;
  destination?: string;
  bucket?: string;
  prefix?: string;
}): Promise<{ job: BackupJob; task: any }> {
  const res = await apiFetch('/backups', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.data;
}

export async function cancelBackup(id: string) {
  const data = await apiFetch(`/backups/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  return data.data;
}

export async function deleteBackup(id: string) {
  const data = await apiFetch(`/backups/${encodeURIComponent(id)}/delete`, { method: 'POST' });
  return data.data;
}

export async function downloadBackup(id: string) {
  const res = await fetch(`${apiBase()}/backups/${encodeURIComponent(id)}/download`, {
    headers: authHeader(),
  });

  if (res.status === 401) {
    localStorage.removeItem('access_token');
    window.location.href = '/admin/login';
    throw new Error('Sessão expirada');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || 'Falha ao baixar o backup');
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const disposition = res.headers.get('content-disposition');
  const fileName = disposition?.includes('filename=') ? disposition.split('filename=')[1]?.replace(/"/g, '') : `backup_${id}.dump`;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export async function restoreBackup(
  id: string,
  body: { type: 'restore_full' | 'restore_schema' | 'restore_files'; target_db?: string; schema?: string; object_key?: string }
) {
  const data = await apiFetch(`/backups/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return data.data;
}

export interface BackupSchedule {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  frequency: string;
  time: string;
  day_of_week: number | null;
  day_of_month: number | null;
  schemas: string[];
  destination: string;
  retention_days: number;
  status: string;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function fetchBackupSchedules(): Promise<BackupSchedule[]> {
  const data = await apiFetch('/backups/schedules');
  return data.data ?? [];
}

export async function createBackupSchedule(values: {
  name?: string;
  type: 'full' | 'schema' | 'files';
  enabled?: boolean;
  frequency?: 'daily' | 'weekly' | 'monthly';
  time?: string;
  day_of_week?: number | null;
  day_of_month?: number | null;
  schemas?: string[];
  destination?: string;
  retention_days?: number;
}): Promise<BackupSchedule> {
  const data = await apiFetch('/backups/schedules', {
    method: 'POST',
    body: JSON.stringify(values),
  });
  return data.data;
}

export async function updateBackupSchedule(id: string, values: Record<string, any>): Promise<BackupSchedule> {
  const data = await apiFetch(`/backups/schedules/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(values),
  });
  return data.data;
}
