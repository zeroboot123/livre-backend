'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Archive,
  ArrowRight,
  BookOpen,
  Braces,
  Check,
  CheckCircle2,
  Container,
  Copy,
  Database,
  ExternalLink,
  Fingerprint,
  FolderUp,
  Globe,
  HardDrive,
  Heart,
  KeyRound,
  LayoutDashboard,
  Lock,
  Network,
  QrCode,
  Rocket,
  RefreshCw,
  ScrollText,
  Server,
  ShieldCheck,
  Table,
  Terminal,
  Timer,
  Users,
  Workflow,
  Zap,
} from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { APP_VERSION } from '@/lib/version';
import { PIX_KEY, PIX_QR_SRC } from '@/lib/site-info';

const STACK_TECHNOLOGIES = [
  'PostgreSQL 16',
  'PostgREST v16',
  'Node.js 22',
  'Fastify',
  'MinIO',
  'Next.js 15',
  'Docker',
];

const NAV_ITEMS = [
  { href: '#sobre', label: 'Sobre' },
  { href: '#funcionalidades', label: 'Funcionalidades' },
  { href: '#arquitetura', label: 'Arquitetura' },
  { href: '#instalacao', label: 'Instalação' },
  { href: '#api', label: 'API' },
  { href: '#seguranca', label: 'Segurança' },
];

export default function Home() {
  const [copied, setCopied] = useState(false);

  const pixKey = PIX_KEY;
  const pixQr = PIX_QR_SRC;

  const copyPixKey = async () => {
    if (!pixKey) return;
    try {
      await navigator.clipboard.writeText(pixKey);
    } catch {
      const el = document.createElement('textarea');
      el.value = pixKey;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC]">
      {/* Navegação */}
      <header className="sticky top-0 z-40 border-b border-[#E2E8F0] bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3">
          <Link href="/" className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2563EB] text-white">
              <Rocket className="h-4 w-4" />
            </span>
            <span className="text-sm font-bold text-[#0F172A]">Livre Backend</span>
            <span className="hidden text-xs text-[#64748B] lg:inline">Plataforma BaaS</span>
          </Link>
          <nav className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="rounded-lg px-2.5 py-1.5 text-sm text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
              >
                {item.label}
              </a>
            ))}
          </nav>
          <Link
            href="/login"
            className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#1E40AF]"
          >
            Acessar o painel
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </header>

      {/* Hero */}
      <section className="bg-gradient-to-br from-[#1D4ED8] via-[#2563EB] to-[#3B82F6]">
        <div className="relative overflow-hidden">
          <div className="absolute -right-16 -top-16 h-64 w-64 rounded-full bg-white/10" />
          <div className="absolute -right-4 top-40 h-40 w-40 rounded-full bg-white/10" />
          <div className="absolute -bottom-24 left-24 h-56 w-56 rounded-full bg-white/5" />
          <div className="relative mx-auto max-w-6xl px-6 py-16 sm:py-20">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-white backdrop-blur">
              <Rocket className="h-3.5 w-3.5" />
              Livre Backend v{APP_VERSION} · Em desenvolvimento
            </span>
            <h1 className="mt-5 text-4xl font-bold tracking-tight text-white sm:text-5xl">
              Livre Backend
            </h1>
            <p className="mt-3 text-lg font-medium text-blue-50 sm:text-xl">
              Plataforma Backend as a Service (BaaS)
            </p>
            <p className="mt-4 max-w-2xl text-sm leading-relaxed text-blue-100 sm:text-base">
              Uma plataforma BaaS própria, modular, leve e segura. Oferece funcionalidades
              similares ao Supabase e à Bubble.io, mas com arquitetura independente — PostgreSQL,
              PostgREST e Node.js — rodando na infraestrutura do próprio usuário.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href="/login"
                className="inline-flex items-center gap-2 rounded-lg bg-white px-5 py-3 text-sm font-semibold text-[#1D4ED8] transition-colors hover:bg-blue-50"
              >
                Acessar o painel
                <ArrowRight className="h-4 w-4" />
              </Link>
              <a
                href="https://github.com/zeroboot123/livre-backend"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-lg border border-white/40 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10"
              >
                Ver no GitHub
                <ExternalLink className="h-4 w-4" />
              </a>
            </div>
            <div className="mt-8 flex flex-wrap gap-2">
              {STACK_TECHNOLOGIES.map((tech) => (
                <span
                  key={tech}
                  className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-3 py-1 text-xs font-medium text-white backdrop-blur"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-white/80" />
                  {tech}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Status */}
      <div className="border-b border-[#E2E8F0] bg-[#F8FAFC]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-3 text-xs text-[#64748B]">
          <span className="inline-flex items-center gap-2 font-semibold text-[#0F172A]">
            <Rocket className="h-3.5 w-3.5 text-[#2563EB]" />
            v{APP_VERSION}
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-[#D97706]" />
            Em desenvolvimento
          </span>
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="h-3.5 w-3.5 text-[#16A34A]" />
            Segurança por padrão
          </span>
          <span className="inline-flex items-center gap-2">
            <Zap className="h-3.5 w-3.5 text-[#D97706]" />
            Gratuito
          </span>
          <a
            href="https://github.com/zeroboot123/livre-backend/blob/main/CHANGELOG.md"
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto inline-flex items-center gap-1 font-medium text-[#2563EB] hover:text-[#1E40AF] sm:ml-0"
          >
            <BookOpen className="h-3.5 w-3.5" />
            Changelog
          </a>
        </div>
      </div>

      <main>
        {/* Sobre */}
        <section id="sobre" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-3xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">Sobre</p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
                Uma plataforma BaaS com cara de startup, custo zero
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-[#64748B] sm:text-base">
                O Livre Backend é uma plataforma Backend as a Service (BaaS) — própria, modular,
                leve e segura. Oferece funcionalidades similares ao Supabase e à Bubble.io, mas com
                arquitetura independente, utilizando PostgreSQL, PostgREST e Node.js.
              </p>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B]">
                O objetivo é simples: entregar uma solução de backend acessível, gratuita e que possa
                rodar na infraestrutura do próprio usuário, sem depender de planos ou de outra
                solução proprietária.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Server className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Self-hosted</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Rode na sua própria VPS, com seus dados e domínio.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Seguro por padrão</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  RLS, JWT, Argon2id e isolamento por schema.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Zap className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Sem custo</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Gratuito para desenvolvedores e empresas.
                </p>
              </Card>
            </div>
          </div>
        </section>

        {/* Funcionalidades */}
        <section id="funcionalidades" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">Funcionalidades</p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
                Tudo que um backend precisa, em um só lugar
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B] sm:text-base">
                Projetos isolados, autenticação robusta, API pública com controle de acesso e editor
                visual de banco — sem precisar montar a stack por conta própria.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Database className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Projetos com schema dedicado</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Cada projeto recebe um schema PostgreSQL próprio (<span className="font-mono">proj_*</span>),
                  com isolamento total entre projetos.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <KeyRound className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Autenticação JWT</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Login com Argon2id, refresh token com rotação automática e revogação por versão de token.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Users className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Tabela User nativa</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Toda aplicação tem a tabela <span className="font-mono">users</span> criada
                  automaticamente, com relacionamentos como no Bubble.io.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Workflow className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Relacionamentos</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Relacionamentos entre tabelas do mesmo schema, com filtros, ordenação e paginação.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <LayoutDashboard className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Painel Administrativo</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Interface web moderna e responsiva para gerenciar usuários, projetos, logs e
                  configurações.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Table className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Visual Database Builder</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Editor visual de banco de dados: criar tabelas, campos e tipos sem escrever SQL.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <FolderUp className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">File Manager</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Upload, download e links públicos para arquivos via MinIO storage.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Braces className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">API Pública</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Tokens por projeto com filtros, ordenação, seleção de colunas e paginação.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Lock className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">RLS (Row Level Security)</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Regras de privacidade por linha aplicadas em toda consulta do projeto.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Archive className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Backup e Restauração</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Backups automatizados com pg_dump e restauração via pg_restore.
                </p>
              </Card>
            </div>
          </div>
        </section>

        {/* Arquitetura */}
        <section id="arquitetura" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">Arquitetura</p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
                Stack enxuta e previsível
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B] sm:text-base">
                Cinco serviços independentes e um banco de dados — tudo orquestrado pelo Docker
                Compose.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <KeyRound className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">Auth Service</h3>
                    <p className="text-xs text-[#64748B]">Porta 3001</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  Autenticação JWT com Argon2id e refresh token rotation.
                </p>
              </Card>
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Globe className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">PostgREST</h3>
                    <p className="text-xs text-[#64748B]">Porta 3000</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  API REST automática sobre os schemas públicos dos projetos.
                </p>
              </Card>
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Server className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">Admin API</h3>
                    <p className="text-xs text-[#64748B]">Porta 3002</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  Backend do painel: projetos, tabelas, API pública, RPC, transações e tasks.
                </p>
              </Card>
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <LayoutDashboard className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">Admin Panel</h3>
                    <p className="text-xs text-[#64748B]">Porta 3003</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  Interface web (Next.js) do painel administrativo.
                </p>
              </Card>
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Database className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">Visual DB</h3>
                    <p className="text-xs text-[#64748B]">Porta 3004</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  Editor visual do banco de dados.
                </p>
              </Card>
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <HardDrive className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">PostgreSQL</h3>
                    <p className="text-xs text-[#64748B]">Porta 5432</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  Bancos por projeto no schema <span className="font-mono">proj_*</span>.
                </p>
              </Card>
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <FolderUp className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">MinIO</h3>
                    <p className="text-xs text-[#64748B]">Porta 9000</p>
                  </div>
                </div>
                <p className="mt-3 text-sm text-[#64748B]">
                  Storage de arquivos com upload, download e links públicos.
                </p>
              </Card>
            </div>

            <p className="mt-6 text-sm text-[#64748B]">
              Todos os serviços se comunicam em uma rede Docker isolada (<span className="font-mono">internal: true</span>),
              com o MinIO sem interface web.
            </p>
          </div>
        </section>

        {/* Instalação */}
        <section id="instalacao" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">Instalação</p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
                Em poucos minutos no seu servidor
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B] sm:text-base">
                Do zero à primeira API rodando na sua infraestrutura.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Terminal className="h-5 w-5" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">Docker Compose</h3>
                </div>
                <pre className="mt-4 overflow-x-auto rounded-xl bg-[#0F172A] p-4 text-left font-mono text-xs text-blue-100 sm:text-sm">
                  <code>{`cp .env.example .env
docker compose up -d
docker compose ps`}</code>
                </pre>
                <p className="mt-4 text-sm text-[#64748B]">
                  Pronto. Os serviços sobem com um único comando e o painel fica disponível em
                  <span className="font-mono"> http://localhost:3003</span>.
                </p>
              </Card>

              <Card>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Container className="h-5 w-5" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">EasyPanel</h3>
                </div>
                <ol className="mt-4 list-decimal space-y-2 pl-6 text-sm text-[#475569]">
                  <li>Criar projeto no EasyPanel com o tipo Docker Compose.</li>
                  <li>Fazer upload do código na VPS.</li>
                  <li>Preencher as variáveis de ambiente (públicas, banco, JWT e MinIO).</li>
                  <li>Configurar as rotas com path prefixes no EasyPanel.</li>
                  <li>Clicar em Deploy e acessar o primeiro administrador.</li>
                </ol>
              </Card>
            </div>

            <div className="mt-8">
              <Card padding="lg">
                <h3 className="text-sm font-semibold text-[#0F172A]">Rotas no EasyPanel</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Cinco rotas, um mesmo domínio, cada uma com path prefix diferente.
                </p>
                <div className="mt-4 overflow-x-auto rounded-xl border border-[#E2E8F0]">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-[#F8FAFC] text-xs uppercase tracking-wide text-[#64748B]">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Rota</th>
                        <th className="px-4 py-3 font-semibold">Porta</th>
                        <th className="px-4 py-3 font-semibold">Serviço</th>
                        <th className="px-4 py-3 font-semibold">Função</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]">
                      <tr>
                        <td className="px-4 py-3 font-mono text-xs text-[#0F172A]">/auth</td>
                        <td className="px-4 py-3 text-[#64748B]">3001</td>
                        <td className="px-4 py-3 text-[#64748B]">auth-service</td>
                        <td className="px-4 py-3 text-[#64748B]">Login, cadastro, autenticação</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-3 font-mono text-xs text-[#0F172A]">/api/rest</td>
                        <td className="px-4 py-3 text-[#64748B]">3000</td>
                        <td className="px-4 py-3 text-[#64748B]">postgrest</td>
                        <td className="px-4 py-3 text-[#64748B]">API REST automática</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-3 font-mono text-xs text-[#0F172A]">/admin</td>
                        <td className="px-4 py-3 text-[#64748B]">3003</td>
                        <td className="px-4 py-3 text-[#64748B]">admin-panel</td>
                        <td className="px-4 py-3 text-[#64748B]">Painel web (Next.js)</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-3 font-mono text-xs text-[#0F172A]">/admin/api</td>
                        <td className="px-4 py-3 text-[#64748B]">3002</td>
                        <td className="px-4 py-3 text-[#64748B]">admin-api</td>
                        <td className="px-4 py-3 text-[#64748B]">Backend do painel</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-3 font-mono text-xs text-[#0F172A]">/admin/visual-db</td>
                        <td className="px-4 py-3 text-[#64748B]">3004</td>
                        <td className="px-4 py-3 text-[#64748B]">visual-db</td>
                        <td className="px-4 py-3 text-[#64748B]">Editor visual do banco</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          </div>
        </section>

        {/* API */}
        <section id="api" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">API</p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
                API pública por projeto
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B] sm:text-base">
                Cada projeto expõe suas tabelas marcadas como públicas em endpoints de dados,
                autenticados por token de acesso (<span className="font-mono">X-API-Key</span> ou
                Bearer).
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card padding="lg">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Braces className="h-5 w-5" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">Dados públicos</h3>
                </div>
                <pre className="mt-4 overflow-x-auto rounded-xl bg-[#0F172A] p-4 text-left font-mono text-xs text-blue-100 sm:text-sm">
                  <code>{`curl -H "X-API-Key: lv_xxx" "https://seu-dominio/admin/api/public/faturas?select=id,valor,status&status=eq.VENCIDA&valor=gte.100&order=vencimento.asc&limit=50"`}</code>
                </pre>
                <ul className="mt-4 space-y-2 text-sm text-[#64748B]">
                  <li>Operadores: <span className="font-mono">eq</span>, <span className="font-mono">neq</span>, <span className="font-mono">gt</span>, <span className="font-mono">gte</span>, <span className="font-mono">lt</span>, <span className="font-mono">lte</span>, <span className="font-mono">like</span>, <span className="font-mono">ilike</span>, <span className="font-mono">in</span>, <span className="font-mono">is</span>, <span className="font-mono">not</span> e <span className="font-mono">or=(...)</span>.</li>
                  <li>Resposta no contrato <span className="font-mono">{`{ data, total, limit, offset }`}</span> com <span className="font-mono">next_cursor</span>.</li>
                  <li>Valores sempre parametrizados e validados pelo tipo da coluna; colunas internas nunca são expostas.</li>
                  <li><span className="font-mono">limit</span> padrão 50, máximo via <span className="font-mono">API_MAX_LIMIT</span> (padrão 1000). Use <span className="font-mono">Prefer: count=none</span> para omitir o total.</li>
                </ul>
              </Card>

              <Card padding="lg">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                    <Terminal className="h-5 w-5" />
                  </div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">RPC e transações</h3>
                </div>
                <pre className="mt-4 overflow-x-auto rounded-xl bg-[#0F172A] p-4 text-left font-mono text-xs text-blue-100 sm:text-sm">
                  <code>{`curl -X POST -H "X-API-Key: lv_xxx" -H "Content-Type: application/json" -d '{"valor": 150}' "https://seu-dominio/admin/api/public/rpc/criar_fatura"`}</code>
                </pre>
                <pre className="mt-3 overflow-x-auto rounded-xl bg-[#0F172A] p-4 text-left font-mono text-xs text-blue-100 sm:text-sm">
                  <code>{`curl -X POST -H "X-API-Key: lv_xxx" -H "Content-Type: application/json" -d '{"operations":[{"method":"insert","table":"faturas","data":{"valor":150}}]}' "https://seu-dominio/admin/api/public/transaction"`}</code>
                </pre>
                <ul className="mt-4 space-y-2 text-sm text-[#64748B]">
                  <li>Permissões por token (<span className="font-mono">read</span>, <span className="font-mono">write</span>, <span className="font-mono">rpc</span>, <span className="font-mono">auth</span>).</li>
                  <li>Transações atômicas (até 50 operações) com rollback total em caso de falha.</li>
                  <li>Idempotência via header <span className="font-mono">Idempotency-Key</span>.</li>
                  <li>Documentação completa: <a href="https://github.com/zeroboot123/livre-backend/blob/main/docs/api/auth-endpoints.md" target="_blank" rel="noopener noreferrer" className="text-[#2563EB] hover:text-[#1E40AF]">docs/api/auth-endpoints.md</a>.</li>
                </ul>
              </Card>
            </div>
          </div>
        </section>

        {/* Segurança */}
        <section id="seguranca" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#2563EB]">Segurança</p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0F172A] sm:text-3xl">
                Proteções por padrão
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-[#64748B] sm:text-base">
                Segurança não é um add-on: cada serviço nasce com práticas rigorosas de hardening.
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <KeyRound className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Hash de senha robusto</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Argon2id no auth-service e scrypt no admin-api.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Fingerprint className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">JWT com issuer verificado</h3>
                <p className="mt-1 text-sm text-[#64748B]">Assinado com HS256 e validação de issuer.</p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <RefreshCw className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Refresh token com rotação</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Rotação automática com lock otimista e revogação por token_version.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Lock className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">RLS no PostgreSQL</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Row Level Security com privacidade por linha em todo o projeto.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Timer className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Rate limiting</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Limite de 60 requisições por minuto no login.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <ScrollText className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Logs de auditoria</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Auditoria de operações sensíveis gravada nos projetos.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <Network className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">Rede Docker isolada</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Rede interna com containers isolados entre si.
                </p>
              </Card>
              <Card>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EFF6FF] text-[#2563EB]">
                  <HardDrive className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-[#0F172A]">MinIO sem interface web</h3>
                <p className="mt-1 text-sm text-[#64748B]">
                  Storage sem console web e backups com pg_dump/pg_restore.
                </p>
              </Card>
            </div>
          </div>
        </section>

        {/* Apoiar */}
        <section id="apoiar" className="scroll-mt-24 py-14">
          <div className="mx-auto max-w-6xl px-6">
            <div className="rounded-2xl border border-[#DBEAFE] bg-[#EFF6FF] p-6 sm:p-8">
              <div className="flex items-start gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#2563EB] text-white">
                  <Heart className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-[#0F172A]">
                    Ajude a manter o Livre Backend gratuito!
                  </h2>
                  <p className="mt-1 text-sm text-[#475569]">
                    Qualquer contribuição é bem-vinda — e totalmente voluntária.
                  </p>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="space-y-3 text-sm leading-relaxed text-[#475569]">
                  <p>
                    O Livre Backend é um projeto desenvolvido com o objetivo de oferecer uma
                    solução acessível para desenvolvedores e empresas.
                  </p>
                  <p>
                    Se este projeto é útil para você, considere fazer uma contribuição financeira.
                    Sua ajuda permite manter a infraestrutura, continuar o desenvolvimento,
                    implementar melhorias e disponibilizar novas funcionalidades.
                  </p>
                  <p className="font-medium text-[#0F172A]">
                    Qualquer contribuição é bem-vinda. Obrigado por apoiar o projeto!
                  </p>
                </div>

                {pixKey && (
                  <div className="rounded-xl border border-[#BFDBFE] bg-white p-5">
                    <div className="flex items-center gap-2">
                      <QrCode className="h-5 w-5 text-[#2563EB]" />
                      <h3 className="text-sm font-semibold text-[#0F172A]">Doar via PIX</h3>
                    </div>

                    <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                      {pixQr && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={pixQr}
                          alt="QR Code PIX para doação"
                          className="h-40 w-40 shrink-0 rounded-lg border border-[#E2E8F0] bg-white object-contain p-1"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-[#94A3B8]">Chave PIX</p>
                        <p className="mt-1 break-all rounded-lg bg-[#F8FAFC] px-3 py-2 font-mono text-sm text-[#0F172A]">
                          {pixKey}
                        </p>
                        <button
                          onClick={copyPixKey}
                          className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] sm:w-auto"
                        >
                          {copied ? (
                            <>
                              <Check className="h-4 w-4" />
                              Copiado!
                            </>
                          ) : (
                            <>
                              <Copy className="h-4 w-4" />
                              Copiar chave PIX
                            </>
                          )}
                        </button>
                        <p className="mt-3 text-xs text-[#64748B]">
                          Qualquer valor é bem-vindo. A contribuição é voluntária e não dá acesso a
                          recursos extras.
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Rodapé */}
      <footer className="border-t border-[#E2E8F0] bg-white">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-6 py-8 text-xs text-[#64748B] sm:flex-row">
          <p>
            Livre Backend v{APP_VERSION} · © 2026 Anderson ·{' '}
            <a
              href="https://zeroboot.com.br"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#2563EB] hover:text-[#1E40AF]"
            >
              zeroboot.com.br
            </a>
          </p>
          <div className="flex items-center gap-4">
            <a
              href="https://github.com/zeroboot123/livre-backend"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#2563EB] hover:text-[#1E40AF]"
            >
              <ExternalLink className="h-3 w-3" />
              GitHub
            </a>
            <a
              href="https://github.com/zeroboot123/livre-backend/blob/main/README.md"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#2563EB] hover:text-[#1E40AF]"
            >
              <BookOpen className="h-3 w-3" />
              Documentação
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
