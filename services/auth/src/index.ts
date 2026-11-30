// Livre Backend — © 2026 Anderson · https://zeroboot.com.br
import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import pino from 'pino';
import { ZodError } from 'zod';
import { config } from './config/index.js';
import { testConnection } from './db/pool.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { healthRoutes } from './routes/health.js';

// Logger Pino JSON com redação de campos sensíveis
const logger = pino({
  level: process.env.LOG_LEVEL || (config.nodeEnv === 'production' ? 'info' : 'debug'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.body.password',
      'req.body.current_password',
      'req.body.new_password',
      'req.body.token',
      'req.body.refresh_token',
      'req.body.access_token',
      'req.body.password_hash',
      'req.body.*.password',
      'req.body.*.token',
      'res.headers["set-cookie"]',
      '*.password_hash',
      '*.refresh_token',
      '*.access_token',
    ],
    censor: '[REDACTED]',
  },
  formatters: {
    level: (label) => ({ level: label }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

const app = Fastify(
  config.nodeEnv !== 'test' ? { loggerInstance: logger } : { logger: false }
);

// Plugins
await app.register(cors, {
  origin: config.cors.origins,
  credentials: true,
});

await app.register(rateLimit, {
  max: 60,
  timeWindow: '1 minute',
});

// Erros de validação/negócio com status HTTP adequado.
app.setErrorHandler((error, request, reply) => {
  if (error instanceof ZodError) {
    return reply
      .code(400)
      .send({ error: error.errors[0]?.message || 'Dados inválidos' });
  }
  const err = error as any;
  const statusCode = err.statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 600) {
    return reply.code(statusCode).send({ error: err.message });
  }
  request.log.error(error as any);
  return reply.code(500).send({ error: err.message || 'Erro interno' });
});

// Rotas
await app.register(healthRoutes, { prefix: '/health' });
await app.register(authRoutes, { prefix: '/auth' });
await app.register(adminRoutes, { prefix: '/auth' });

// Inicialização
try {
  const dbOk = await testConnection();
  if (!dbOk) {
    console.error('Falha na conexão com PostgreSQL');
    process.exit(1);
  }
  console.log('✅ Conectado ao PostgreSQL');

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`✅ Auth Service rodando na porta ${config.port}`);
} catch (err) {
  console.error('Erro ao iniciar:', err);
  process.exit(1);
}
