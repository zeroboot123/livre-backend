'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Database, Download, HardDrive, Plus, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, StatCard } from '@/components/ui/Card';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { Table } from '@/components/ui/Table';
import { Toast, type ToastKind } from '@/components/ui/Toast';
import { apiFetch } from '@/lib/api-client';
import {
  createBackupJob,
  createBackupSchedule,
  cancelBackup,
  deleteBackup,
  downloadBackup,
  fetchBackupDashboard,
  fetchBackupJob,
  fetchBackupJobs,
  fetchBackupSchedules,
  restoreBackup,
  updateBackupSchedule,
} from '@/lib/data-api';
import type { BackupDashboard, BackupJob, BackupSchedule } from '@/lib/data-api';

function formatBytes(bytes?: number | null): string {
  if (bytes == null) return '-';
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '-';
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

function formatDateTime(value?: string | null): string {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('pt-BR');
}

function statusBadge(status: string) {
  switch (status) {
    case 'completed':
      return <Badge variant="success">Concluído</Badge>;
    case 'failed':
      return <Badge variant="error">Falhou</Badge>;
    case 'running':
      return <Badge variant="info">Executando</Badge>;
    case 'pending':
      return <Badge variant="warning">Pendente</Badge>;
    case 'cancelled':
      return <Badge variant="default">Cancelado</Badge>;
    case 'deleted':
      return <Badge variant="default">Excluído</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

function typeBadge(type: string) {
  switch (type) {
    case 'full':
      return <Badge variant="info">Full</Badge>;
    case 'schema':
      return <Badge variant="default">Schema</Badge>;
    case 'files':
      return <Badge variant="default">Arquivos</Badge>;
    default:
      return <Badge>{type}</Badge>;
  }
}

export default function BackupsPage() {
  const [dashboard, setDashboard] = useState<BackupDashboard | null>(null);
  const [jobs, setJobs] = useState<BackupJob[]>([]);
  const [jobsTotal, setJobsTotal] = useState(0);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [schedules, setSchedules] = useState<BackupSchedule[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [loadingSchedules, setLoadingSchedules] = useState(true);

  const [toast, setToast] = useState<{ message: string | null; kind: ToastKind }>({ message: null, kind: 'success' });
  const notify = (message: string, kind: ToastKind = 'success') => setToast({ message, kind });

  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');

  // Modal: backup manual
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [backupType, setBackupType] = useState<'full' | 'schema' | 'files'>('full');
  const [backupSchemas, setBackupSchemas] = useState<string[]>([]);
  const [backupDestination, setBackupDestination] = useState('local');
  const [backupSaving, setBackupSaving] = useState(false);

  // Modal: restore
  const [restoreTarget, setRestoreTarget] = useState<BackupJob | null>(null);
  const [restoreType, setRestoreType] = useState<'restore_full' | 'restore_schema' | 'restore_files'>('restore_full');
  const [restoreTargetDb, setRestoreTargetDb] = useState('');
  const [restoreSchema, setRestoreSchema] = useState('');
  const [restoreObjectKey, setRestoreObjectKey] = useState('');
  const [restoreSaving, setRestoreSaving] = useState(false);

  // Modal: detalhe do job (logs)
  const [detail, setDetail] = useState<{ job: BackupJob; logs: any[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Modal: exclusão
  const [deleteTarget, setDeleteTarget] = useState<BackupJob | null>(null);

  // Modal: agendamento
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleType, setScheduleType] = useState<'full' | 'schema' | 'files'>('full');
  const [scheduleEnabled, setScheduleEnabled] = useState(true);
  const [scheduleFrequency, setScheduleFrequency] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [scheduleTime, setScheduleTime] = useState('03:00');
  const [scheduleDayOfWeek, setScheduleDayOfWeek] = useState<number | null>(null);
  const [scheduleDayOfMonth, setScheduleDayOfMonth] = useState<number | null>(null);
  const [scheduleSchemas, setScheduleSchemas] = useState<string[]>([]);
  const [scheduleDestination, setScheduleDestination] = useState('local');
  const [scheduleRetention, setScheduleRetention] = useState(7);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [scheduleName, setScheduleName] = useState('');

  const loadDashboard = useCallback(async () => {
    try {
      setDashboard(await fetchBackupDashboard());
    } catch {
      /* ignore */
    }
  }, []);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const res = await fetchBackupJobs({ status: statusFilter || undefined, type: typeFilter || undefined });
      setJobs(res.jobs);
      setJobsTotal(res.total);
    } catch {
      /* ignore */
    } finally {
      setLoadingJobs(false);
    }
  }, [statusFilter, typeFilter]);

  useEffect(() => {
    loadDashboard();
    loadJobs();
  }, [loadDashboard, loadJobs]);

  useEffect(() => {
    const loadS = async () => {
      setLoadingSchedules(true);
      try {
        setSchedules(await fetchBackupSchedules());
      } catch {
        /* ignore */
      } finally {
        setLoadingSchedules(false);
      }
    };
    loadS();
  }, []);

  useEffect(() => {
    const loadP = async () => {
      try {
        const data = await apiFetch('/projects');
        setProjects(data.projects ?? []);
      } catch {
        /* ignore */
      }
    };
    loadP();
  }, []);

  const openBackupModal = () => {
    setBackupType('full');
    setBackupSchemas([]);
    setBackupDestination('local');
    setBackupModalOpen(true);
  };

  const toggleBackupSchema = (schema: string) => {
    setBackupSchemas((prev) => (prev.includes(schema) ? prev.filter((s) => s !== schema) : [...prev, schema]));
  };

  const createBackup = async () => {
    setBackupSaving(true);
    try {
      await createBackupJob({
        type: backupType,
        schemas: backupSchemas.length ? backupSchemas : undefined,
        destination: backupType === 'files' ? backupDestination : undefined,
      });
      setBackupModalOpen(false);
      notify(backupType === 'full' ? 'Backup full iniciado com sucesso' : `Backup (${backupType}) iniciado com sucesso`);
      await loadDashboard();
      await loadJobs();
    } catch (err: any) {
      notify(err?.message || 'Erro ao criar backup', 'error');
    } finally {
      setBackupSaving(false);
    }
  };

  const openRestore = (job: BackupJob) => {
    const t = job.type === 'schema' ? 'restore_schema' : job.type === 'files' ? 'restore_files' : 'restore_full';
    setRestoreTarget(job);
    setRestoreType(t);
    setRestoreTargetDb('');
    setRestoreSchema('');
    setRestoreObjectKey(job.file_key || '');
  };

  const runRestore = async () => {
    if (!restoreTarget) return;
    setRestoreSaving(true);
    try {
      await restoreBackup(restoreTarget.id, {
        type: restoreType,
        target_db: restoreType === 'restore_full' ? restoreTargetDb || undefined : undefined,
        schema: restoreType === 'restore_schema' ? restoreSchema || undefined : undefined,
        object_key: restoreType === 'restore_files' ? restoreObjectKey || undefined : undefined,
      });
      notify('Restore solicitado com sucesso');
      setRestoreTarget(null);
      await loadJobs();
    } catch (err: any) {
      notify(err?.message || 'Erro ao solicitar restore', 'error');
    } finally {
      setRestoreSaving(false);
    }
  };

  const openDetail = async (job: BackupJob) => {
    setDetailLoading(true);
    try {
      const res = await fetchBackupJob(job.id);
      setDetail(res);
    } catch {
      /* ignore */
    } finally {
      setDetailLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteBackup(deleteTarget.id);
      notify('Backup excluído com sucesso');
      setDeleteTarget(null);
      await loadJobs();
    } catch (err: any) {
      notify(err?.message || 'Erro ao excluir backup', 'error');
    }
  };

  const handleCancel = async (job: BackupJob) => {
    try {
      await cancelBackup(job.id);
      notify('Backup cancelado');
      await loadJobs();
    } catch (err: any) {
      notify(err?.message || 'Erro ao cancelar backup', 'error');
    }
  };

  const handleDownload = async (job: BackupJob) => {
    try {
      await downloadBackup(job.id);
      notify('Download iniciado');
    } catch (err: any) {
      notify(err?.message || 'Erro ao baixar backup', 'error');
    }
  };

  const toggleScheduleEnabled = async (s: BackupSchedule) => {
    const enabled = !s.enabled;
    try {
      const updated = await updateBackupSchedule(s.id, { enabled });
      setSchedules((prev) => prev.map((x) => (x.id === s.id ? updated : x)));
      notify(enabled ? 'Agendamento ativado' : 'Agendamento pausado');
    } catch (err: any) {
      notify(err?.message || 'Erro ao atualizar agendamento', 'error');
    }
  };

  const saveSchedule = async () => {
    setScheduleSaving(true);
    try {
      const payload = {
        name: scheduleName.trim() || `backup_${scheduleType}`,
        type: scheduleType,
        enabled: scheduleEnabled,
        frequency: scheduleFrequency,
        time: scheduleTime,
        day_of_week: scheduleFrequency === 'weekly' ? scheduleDayOfWeek : null,
        day_of_month: scheduleFrequency === 'monthly' ? scheduleDayOfMonth : null,
        schemas: scheduleSchemas,
        destination: scheduleDestination,
        retention_days: scheduleRetention,
      };
      if (editingScheduleId) {
        await updateBackupSchedule(editingScheduleId, payload);
      } else {
        await createBackupSchedule(payload);
      }
      setScheduleModalOpen(false);
      setEditingScheduleId(null);
      notify('Agendamento salvo com sucesso');
      await loadSchedules();
    } catch (err: any) {
      notify(err?.message || 'Erro ao salvar agendamento', 'error');
    } finally {
      setScheduleSaving(false);
    }
  };

  const loadSchedules = useCallback(async () => {
    setLoadingSchedules(true);
    try {
      setSchedules(await fetchBackupSchedules());
    } catch {
      /* ignore */
    } finally {
      setLoadingSchedules(false);
    }
  }, []);

  // ============================================================
  // Render
  // ============================================================
  const storage = dashboard?.storage;
  const storageUsed = Number(storage?.used_bytes ?? 0);
  const storageCapacity = Number(storage?.capacity_bytes ?? 0);
  const storagePct = storageCapacity > 0 ? Math.min(100, Math.round((storageUsed / storageCapacity) * 100)) : 0;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-[#0F172A]">
            <HardDrive className="h-6 w-6 text-[#2563EB]" />
            Backups
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Controle de backups, agendamento, histórico, storage e restauração.
          </p>
        </div>
        <Button icon={<Plus className="h-4 w-4" />} onClick={openBackupModal}>
          Backup manual
        </Button>
      </div>

      {/* Dashboard */}
      <div className="mb-8 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total de backups" value={`${dashboard?.jobs?.completed ?? 0} / ${dashboard?.jobs?.total ?? 0}`} icon="💾" />
        <StatCard
          label="Último backup"
          value={dashboard?.lastBackup ? String(dashboard.lastBackup.status) : 'Nenhum'}
          icon="🕐"
        />
        <StatCard label="Falhas" value={dashboard?.jobs?.failed ?? 0} icon="⚠️" />
        <StatCard
          label="Storage usado"
          value={`${formatBytes(storageUsed)} / ${formatBytes(storageCapacity)}`}
          icon="💿"
        />
      </div>

      <div className="mb-8 grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Storage */}
        <Card className="lg:col-span-1">
          <div className="mb-4 flex items-center gap-2">
            <Database className="h-5 w-5 text-[#2563EB]" />
            <h2 className="text-base font-semibold text-[#0F172A]">Storage</h2>
          </div>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-[#64748B]">Destino</span>
              <span className="font-medium text-[#0F172A]">{storage?.destination ?? 'local'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#64748B]">Retenção</span>
              <span className="font-medium text-[#0F172A]">{storage?.retention_days ?? 7} dias</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#64748B]">Criptografia</span>
              <span className="font-medium text-[#0F172A]">{storage?.encryption_enabled ? 'Ativa' : 'Inativa'}</span>
            </div>
            <div>
              <div className="mb-1 flex justify-between text-xs text-[#64748B]">
                <span>Uso do armazenamento</span>
                <span>{storagePct}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#E2E8F0]">
                <div className="h-full rounded-full bg-[#2563EB]" style={{ width: `${storagePct}%` }} />
              </div>
              <p className="mt-1 text-xs text-[#94A3B8]">
                {formatBytes(storageUsed)} de {formatBytes(storageCapacity)} utilizados
              </p>
            </div>
          </div>
        </Card>

        {/* Agendamento */}
        <Card className="lg:col-span-1">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-5 w-5 text-[#2563EB]" />
              <h2 className="text-base font-semibold text-[#0F172A]">Agendamento</h2>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingScheduleId(null);
                setScheduleType('full');
                setScheduleEnabled(true);
                setScheduleFrequency('daily');
                setScheduleTime('03:00');
                setScheduleDayOfWeek(null);
                setScheduleDayOfMonth(null);
                setScheduleSchemas([]);
                setScheduleDestination('local');
                setScheduleRetention(7);
                setScheduleModalOpen(true);
              }}
            >
              Novo
            </Button>
          </div>
          <div className="max-h-64 space-y-3 overflow-y-auto">
            {loadingSchedules && <p className="text-sm text-[#94A3B8]">Carregando...</p>}
            {!loadingSchedules && schedules.length === 0 && (
              <p className="text-sm text-[#94A3B8]">Nenhum agendamento configurado.</p>
            )}
            {schedules.map((s) => (
              <div key={s.id} className="rounded-lg border border-[#E2E8F0] p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-[#0F172A]">{s.name}</p>
                  {statusBadge(s.status)}
                </div>
                <p className="mt-1 text-xs text-[#64748B]">
                  {typeBadge(s.type)} · {s.frequency} às {s.time}
                  {s.frequency === 'weekly' && ` (dia ${s.day_of_week ?? '-'})`}
                  {s.frequency === 'monthly' && ` (dia ${s.day_of_month ?? '-'})`}
                </p>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  Próximo: {formatDateTime(s.next_run_at)} · Retenção: {s.retention_days} dias
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <Button
                    size="sm"
                    variant={s.enabled ? 'secondary' : 'primary'}
                    onClick={() => toggleScheduleEnabled(s)}
                  >
                    {s.enabled ? 'Pausar' : 'Ativar'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Histórico */}
      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#0F172A]">Histórico de backups</h2>
          <div className="flex items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
            >
              <option value="">Todos os status</option>
              <option value="completed">Concluído</option>
              <option value="failed">Falhou</option>
              <option value="running">Executando</option>
              <option value="pending">Pendente</option>
              <option value="cancelled">Cancelado</option>
            </select>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-lg border border-[#E2E8F0] px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
            >
              <option value="">Todos os tipos</option>
              <option value="full">Full</option>
              <option value="schema">Schema</option>
              <option value="files">Arquivos</option>
            </select>
            <Button size="sm" variant="secondary" onClick={loadJobs}>
              Filtrar
            </Button>
          </div>
        </div>
        <Table
          columns={[
            { key: 'name', label: 'Backup' },
            { key: 'type', label: 'Tipo' },
            { key: 'status', label: 'Status' },
            { key: 'size_bytes', label: 'Tamanho' },
            { key: 'created_at', label: 'Início' },
            { key: 'duration_ms', label: 'Duração' },
            { key: 'actions', label: 'Ações' },
          ]}
          data={jobs}
          loading={loadingJobs}
          emptyMessage="Nenhum backup encontrado"
        />
        <p className="mt-2 text-xs text-[#94A3B8]">Total: {jobsTotal} registros</p>
      </Card>

      {/* Modais */}
      {/* Backup manual */}
      <Modal open={backupModalOpen} onClose={() => setBackupModalOpen(false)} title="Backup manual" size="md">
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-800">Tipo</label>
            <div className="flex flex-wrap gap-2">
              {(['full', 'schema', 'files'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setBackupType(t)}
                  className={`rounded-lg px-3 py-2 text-sm font-medium border ${
                    backupType === t
                      ? 'bg-[#2563EB] text-white border-[#2563EB]'
                      : 'bg-white text-[#475569] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                  }`}
                >
                  {t === 'full' ? 'Full (banco)' : t === 'schema' ? 'Por schema' : 'Arquivos (MinIO)'}
                </button>
              ))}
            </div>
          </div>

          {backupType === 'schema' && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Schemas (projetos)</label>
              <div className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-[#E2E8F0] p-3">
                {projects.length === 0 && <p className="text-sm text-[#94A3B8]">Nenhum projeto encontrado.</p>}
                {projects.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm text-[#0F172A]">
                    <input
                      type="checkbox"
                      checked={backupSchemas.includes(p.schema_name)}
                      onChange={() => toggleBackupSchema(p.schema_name)}
                      className="rounded border-[#E2E8F0] text-[#2563EB]"
                    />
                    <span>{p.name}</span>
                    <span className="font-mono text-xs text-[#94A3B8]">{p.schema_name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {backupType === 'files' && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Destino</label>
              <select
                value={backupDestination}
                onChange={(e) => setBackupDestination(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                <option value="local">Local</option>
                <option value="minio">MinIO</option>
                <option value="s3">S3</option>
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setBackupModalOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={createBackup} loading={backupSaving}>
              {backupSaving ? 'Iniciando...' : 'Iniciar backup'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Restore */}
      <Modal open={!!restoreTarget} onClose={() => setRestoreTarget(null)} title="Restaurar backup" size="md">
        {restoreTarget && (
          <div className="space-y-4">
            <p className="text-sm text-[#64748B]">
              Restaurar o backup <strong>{restoreTarget.name}</strong> ({typeBadge(restoreTarget.type)}).
              Esta ação cria um ambiente de restauração isolado e não altera os dados atuais.
            </p>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Tipo de restore</label>
              <select
                value={restoreType}
                onChange={(e) => setRestoreType(e.target.value as any)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                <option value="restore_full">Full (banco inteiro)</option>
                <option value="restore_schema">Por schema</option>
                <option value="restore_files">Arquivos (MinIO)</option>
              </select>
            </div>
            {restoreType === 'restore_full' && (
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-800">Banco alvo (opcional)</label>
                <input
                  value={restoreTargetDb}
                  onChange={(e) => setRestoreTargetDb(e.target.value)}
                  placeholder="Vazio = criar banco temporário"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
              </div>
            )}
            {restoreType === 'restore_schema' && (
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-800">Schema</label>
                <input
                  value={restoreSchema}
                  onChange={(e) => setRestoreSchema(e.target.value)}
                  placeholder="Ex.: proj_gpdv"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
              </div>
            )}
            {restoreType === 'restore_files' && (
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-800">Chave do objeto</label>
                <input
                  value={restoreObjectKey}
                  onChange={(e) => setRestoreObjectKey(e.target.value)}
                  placeholder="Caminho do objeto no storage"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setRestoreTarget(null)}>
                Cancelar
              </Button>
              <Button onClick={runRestore} loading={restoreSaving}>
                {restoreSaving ? 'Solicitando...' : 'Confirmar restore'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Detalhe do job */}
      <Modal open={!!detail} onClose={() => setDetail(null)} title="Detalhe do backup" size="md">
        {detail && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div>
                <p className="text-xs text-[#94A3B8]">Status</p>
                <p className="font-medium text-[#0F172A]">{statusBadge(detail.job.status)}</p>
              </div>
              <div>
                <p className="text-xs text-[#94A3B8]">Tipo</p>
                <p className="font-medium text-[#0F172A]">{typeBadge(detail.job.type)}</p>
              </div>
              <div>
                <p className="text-xs text-[#94A3B8]">Tamanho</p>
                <p className="font-medium text-[#0F172A]">{formatBytes(detail.job.size_bytes)}</p>
              </div>
              <div>
                <p className="text-xs text-[#94A3B8]">Duração</p>
                <p className="font-medium text-[#0F172A]">{detail.job.duration_ms ? `${detail.job.duration_ms} ms` : '-'}</p>
              </div>
            </div>
            {detail.job.error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {detail.job.error}
              </div>
            )}
            <div>
              <p className="mb-2 text-sm font-medium text-slate-800">Logs</p>
              <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-[#E2E8F0] p-3">
                {detailLoading && <p className="text-sm text-[#94A3B8]">Carregando logs...</p>}
                {!detailLoading && detail.logs.length === 0 && (
                  <p className="text-sm text-[#94A3B8]">Nenhum log registrado.</p>
                )}
                {detail.logs.map((l: any) => (
                  <div key={l.id} className="text-xs">
                    <span className="font-medium text-[#0F172A]">{l.level}</span>
                    <span className="ml-2 text-[#94A3B8]">{formatDateTime(l.created_at)}</span>
                    <p className="text-[#475569]">{l.message}</p>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setDetail(null)}>
                Fechar
              </Button>
              <Button
                variant="secondary"
                icon={<Download className="h-4 w-4" />}
                onClick={() => handleDownload(detail.job)}
              >
                Baixar
              </Button>
              <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => openRestore(detail.job)}>
                Restaurar
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Excluir */}
      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Excluir backup"
        message="Esta ação remove o arquivo de backup do destino (local ou storage). Esta operação não pode ser desfeita."
        confirmText="Excluir"
        danger
      />

      {/* Agendamento */}
      <Modal open={scheduleModalOpen} onClose={() => setScheduleModalOpen(false)} title="Novo agendamento" size="md">
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-800">Nome</label>
            <input
              value={scheduleName}
              onChange={(e) => setScheduleName(e.target.value)}
              placeholder={`backup_${scheduleType}`}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Tipo</label>
              <select
                value={scheduleType}
                onChange={(e) => setScheduleType(e.target.value as any)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                <option value="full">Full (banco)</option>
                <option value="schema">Por schema</option>
                <option value="files">Arquivos (MinIO)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Frequência</label>
              <select
                value={scheduleFrequency}
                onChange={(e) => setScheduleFrequency(e.target.value as any)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                <option value="daily">Diária</option>
                <option value="weekly">Semanal</option>
                <option value="monthly">Mensal</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Hora</label>
              <input
                type="time"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Retenção (dias)</label>
              <input
                type="number"
                min={1}
                value={scheduleRetention}
                onChange={(e) => setScheduleRetention(Number(e.target.value) || 7)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
          </div>
          {scheduleFrequency === 'weekly' && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Dia da semana</label>
              <select
                value={scheduleDayOfWeek ?? ''}
                onChange={(e) => setScheduleDayOfWeek(e.target.value ? Number(e.target.value) : null)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              >
                {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                  <option key={d} value={d}>
                    {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][d]}
                  </option>
                ))}
              </select>
            </div>
          )}
          {scheduleFrequency === 'monthly' && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Dia do mês</label>
              <input
                type="number"
                min={1}
                max={28}
                value={scheduleDayOfMonth ?? ''}
                onChange={(e) => setScheduleDayOfMonth(e.target.value ? Number(e.target.value) : null)}
                placeholder="1-28"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              />
            </div>
          )}
          {scheduleType === 'schema' && (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-800">Schemas (projetos)</label>
              <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-[#E2E8F0] p-3">
                {projects.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm text-[#0F172A]">
                    <input
                      type="checkbox"
                      checked={scheduleSchemas.includes(p.schema_name)}
                      onChange={() =>
                        setScheduleSchemas((prev) =>
                          prev.includes(p.schema_name) ? prev.filter((s) => s !== p.schema_name) : [...prev, p.schema_name]
                        )
                      }
                      className="rounded border-[#E2E8F0] text-[#2563EB]"
                    />
                    <span>{p.name}</span>
                    <span className="font-mono text-xs text-[#94A3B8]">{p.schema_name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setScheduleModalOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={saveSchedule} loading={scheduleSaving}>
              {scheduleSaving ? 'Salvando...' : 'Salvar'}
            </Button>
          </div>
        </div>
      </Modal>

      <Toast message={toast.message} kind={toast.kind} onClose={() => setToast({ ...toast, message: null })} />
    </div>
  );
}
