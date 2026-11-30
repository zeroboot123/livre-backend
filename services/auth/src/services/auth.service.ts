import { sql } from '../db/pool.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { generateAccessToken, generateRefreshToken, hashToken } from '../utils/crypto.js';
import { parseDuration } from '../utils/helpers.js';
import { decryptSecret } from '../utils/secret-box.js';
import { config } from '../config/index.js';
import nodemailer from 'nodemailer';

interface RegisterInput {
  email: string;
  password: string;
  name: string;
}

interface LoginInput {
  email: string;
  password: string;
}

interface SmtpSettings {
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  smtp_password: string;
  from_name: string;
  from_email: string;
  encryption: string;
}

// Cria o transporter SMTP a partir das configurações salvas no painel.
// Mantém o mesmo comportamento do admin-api (inclusive TLS sem validação
// estrita de certificado), para que ambos os serviços usem o mesmo servidor.
function createTransporter(settings: SmtpSettings) {
  const transporterConfig: Record<string, any> = {
    host: settings.smtp_host,
    port: Number(settings.smtp_port) || 587,
  };

  if (settings.encryption === 'ssl') {
    transporterConfig.secure = true;
  } else if (settings.encryption === 'tls') {
    transporterConfig.secure = false;
    transporterConfig.tls = { rejectUnauthorized: false };
  } else {
    transporterConfig.secure = false;
  }

  if (settings.smtp_username && settings.smtp_password) {
    transporterConfig.auth = {
      user: settings.smtp_username,
      pass: settings.smtp_password,
    };
  }

  return nodemailer.createTransport(transporterConfig);
}

// Formata o remetente, usando apenas o email quando o nome não foi informado.
function formatFrom(fromName: string, fromEmail: string) {
  const email = (fromEmail || '').trim();
  const name = (fromName || '').trim();
  if (!name) return email;
  return `"${name}" <${email}>`;
}

// Link de redefinição de senha (rota do painel).
function buildResetUrl(token: string) {
  return `${config.publicUrl.replace(/\/+$/, '')}/admin/reset-password?token=${token}`;
}

// Status de instalação: true enquanto não existir nenhum usuário.
export async function getSetupStatus() {
  const [row] = await sql`SELECT COUNT(*)::int AS count FROM livre_auth.users`;
  return { needsSetup: row.count === 0 };
}

// Registro do primeiro administrador (somente na primeira instalação).
export async function register(input: RegisterInput) {
  const passwordHash = await hashPassword(input.password);

  const result = await sql.begin(async (tx) => {
    // Serializa tentativas concorrentes de setup.
    await tx`SELECT pg_advisory_xact_lock(741852963)`;

    const [row] = await tx`SELECT COUNT(*)::int AS count FROM livre_auth.users`;
    if (row.count > 0) return { blocked: true as const };

    const [user] = await tx`
      INSERT INTO livre_auth.users (email, password_hash, name, role)
      VALUES (${input.email}, ${passwordHash}, ${input.name}, 'admin')
      RETURNING id, email, name, role, created_at
    `;
    return { user };
  });

  if ('blocked' in result) {
    const err: any = new Error(
      'Cadastro público desativado. Crie novos usuários pelo painel.'
    );
    err.statusCode = 403;
    throw err;
  }

  return {
    user: result.user,
    message: 'Administrador criado com sucesso.',
  };
}

// Criação de usuários do sistema pelo painel (após o setup inicial).
export async function createUser(input: RegisterInput & { role?: string }) {
  const passwordHash = await hashPassword(input.password);
  const role = input.role === 'admin' ? 'admin' : 'user';

  const [user] = await sql`
    INSERT INTO livre_auth.users (email, password_hash, name, role)
    VALUES (${input.email}, ${passwordHash}, ${input.name}, ${role})
    RETURNING id, email, name, role, created_at
  `;

  return { user, message: 'Usuário criado com sucesso.' };
}

// Alteração da própria senha (exige a senha atual).
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string
) {
  const [user] = await sql`
    SELECT id, password_hash FROM livre_auth.users WHERE id = ${userId}
  `;
  if (!user) {
    const err: any = new Error('Usuário não encontrado');
    err.statusCode = 404;
    throw err;
  }

  const valid = await verifyPassword(currentPassword, user.password_hash);
  if (!valid) {
    const err: any = new Error('Senha atual incorreta');
    err.statusCode = 400;
    throw err;
  }

  const passwordHash = await hashPassword(newPassword);
  await sql.begin(async (tx) => {
    await tx`
      UPDATE livre_auth.users
      SET password_hash = ${passwordHash}, updated_at = NOW()
      WHERE id = ${userId}
    `;
    // Revoga sessões existentes por segurança.
    await tx`
      UPDATE livre_auth.sessions SET revoked = TRUE WHERE user_id = ${userId}
    `;
  });

  return { message: 'Senha alterada com sucesso.' };
}

// Redefinição de senha de outro usuário pelo painel.
export async function setUserPassword(userId: string, newPassword: string) {
  const passwordHash = await hashPassword(newPassword);

  const [user] = await sql`
    UPDATE livre_auth.users
    SET password_hash = ${passwordHash}, updated_at = NOW()
    WHERE id = ${userId}
    RETURNING id, email, name
  `;
  if (!user) {
    const err: any = new Error('Usuário não encontrado');
    err.statusCode = 404;
    throw err;
  }

  await sql`
    UPDATE livre_auth.sessions SET revoked = TRUE WHERE user_id = ${userId}
  `;

  return { user, message: 'Senha atualizada com sucesso.' };
}

// Login
export async function login(input: LoginInput) {
  const [user] = await sql`
    SELECT id, email, password_hash, name, active, blocked, role
    FROM livre_auth.users
    WHERE email = ${input.email}
  `;

  if (!user) {
    const errCredenciais = new Error('Credenciais inválidas');
    errCredenciais.statusCode = 401;
    throw errCredenciais;
  }

  if (!user.active) {
    const errDesativado = new Error('Usuário desativado');
    errDesativado.statusCode = 403;
    throw errDesativado;
  }

  if (user.blocked) {
    const errBloqueado = new Error('Usuário bloqueado');
    errBloqueado.statusCode = 403;
    throw errBloqueado;
  }

  const valid = await verifyPassword(input.password, user.password_hash);
  if (!valid) {
    const errCredenciais = new Error('Credenciais inválidas');
    errCredenciais.statusCode = 401;
    throw errCredenciais;
  }

  // Gerar tokens
  const accessToken = await generateAccessToken({
    sub: user.id,
    email: user.email,
    role: user.role || 'user',
  });

  const refreshToken = await generateRefreshToken();
  const refreshTokenHash = await hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + parseDuration(config.jwt.refreshExpiration) * 1000);

  await sql`
    INSERT INTO livre_auth.sessions (user_id, refresh_token_hash, expires_at)
    VALUES (${user.id}, ${refreshTokenHash}, ${expiresAt})
  `;

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: parseDuration(config.jwt.expiration),
    token_type: 'Bearer',
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role || 'user',
    },
  };
}

// Refresh token
export async function refresh(refreshToken: string) {
  const tokenHash = await hashToken(refreshToken);

  // Usa transação com FOR UPDATE para evitar race condition:
  // duas requisições simultâneas com o mesmo refresh token não podem
  // ambas criar uma nova sessão válida.
  const result = await sql.begin(async (tx) => {
    const [session] = await tx`
      SELECT s.id, s.user_id, s.revoked, s.expires_at, u.email, u.active, u.blocked
      FROM livre_auth.sessions s
      JOIN livre_auth.users u ON u.id = s.user_id
      WHERE s.refresh_token_hash = ${tokenHash}
      FOR UPDATE
    `;

    if (!session || session.revoked || session.expires_at < new Date()) {
      const errRefreshInvalido = new Error('Refresh token inválido ou expirado');
      errRefreshInvalido.statusCode = 401;
      throw errRefreshInvalido;
    }

    if (!session.active || session.blocked) {
      // Revogar sessão se usuário estiver bloqueado
      await tx`UPDATE livre_auth.sessions SET revoked = TRUE WHERE id = ${session.id}`;
      const errBloqueadoRefresh = new Error('Usuário bloqueado ou desativado');
      errBloqueadoRefresh.statusCode = 403;
      throw errBloqueadoRefresh;
    }

    // Revogar token antigo (rotação)
    await tx`UPDATE livre_auth.sessions SET revoked = TRUE WHERE id = ${session.id}`;

    // Gerar novos tokens
    const newAccessToken = await generateAccessToken({
      sub: session.user_id,
      email: session.email,
      role: 'user',
    });

    const newRefreshToken = await generateRefreshToken();
    const newRefreshTokenHash = await hashToken(newRefreshToken);
    const expiresAt = new Date(Date.now() + parseDuration(config.jwt.refreshExpiration) * 1000);

    await tx`
      INSERT INTO livre_auth.sessions (user_id, refresh_token_hash, expires_at)
      VALUES (${session.user_id}, ${newRefreshTokenHash}, ${expiresAt})
    `;

    return {
      access_token: newAccessToken,
      refresh_token: newRefreshToken,
      expires_in: parseDuration(config.jwt.expiration),
      token_type: 'Bearer',
    };
  });

  return result;
}

// Logout (revogar refresh token)
export async function logout(refreshToken: string) {
  const tokenHash = await hashToken(refreshToken);

  await sql`
    UPDATE livre_auth.sessions
    SET revoked = TRUE
    WHERE refresh_token_hash = ${tokenHash}
  `;
}

// Forgot password
export async function forgotPassword(email: string) {
  const [user] = await sql`
    SELECT id FROM livre_auth.users WHERE email = ${email}
  `;

  if (!user) return; // Não revelar se email existe

  const resetToken = await generateRefreshToken();
  const expiresAt = new Date(Date.now() + 3600000); // 1 hora

  await sql`
    INSERT INTO livre_auth.password_resets (user_id, token, expires_at)
    VALUES (${user.id}, ${resetToken}, ${expiresAt})
  `;

  try {
    const [settings] = await sql`
      SELECT * FROM livre_auth.email_settings WHERE id = 1
    `;

    if (!settings || !settings.smtp_host) {
      console.warn(
        `[forgot-password] SMTP do painel não configurado em livre_auth.email_settings. ` +
        `Configure em /admin/settings. Link de fallback: ${buildResetUrl(resetToken)}`
      );
      return;
    }

    const transporter = createTransporter({
      smtp_host: settings.smtp_host,
      smtp_port: settings.smtp_port,
      smtp_username: settings.smtp_username,
      smtp_password: decryptSecret(settings.smtp_password || ''),
      from_name: settings.from_name,
      from_email: settings.from_email,
      encryption: settings.encryption,
    });

    const resetUrl = buildResetUrl(resetToken);

    const info = await transporter.sendMail({
      from: formatFrom(settings.from_name, settings.from_email),
      to: email,
      subject: 'Recuperação de senha - Livre Backend',
      html: `
        <p>Clique no link abaixo para redefinir sua senha:</p>
        <p><a href="${resetUrl}">${resetUrl}</a></p>
        <p>Este link expira em 1 hora.</p>
      `,
    });

    console.log(
      `[forgot-password] Email de recuperação enviado para ${email} ` +
      `(messageId=${info.messageId || 'n/a'})`
    );
  } catch (err: any) {
    console.error(
      `[forgot-password] Falha ao enviar email de recuperação para ${email}: ` +
      `${err?.message || err}`
    );
    if (err?.code) console.error(`[forgot-password] Código de erro SMTP: ${err.code}`);
  }
}

// Reset password
export async function resetPassword(token: string, newPassword: string) {
  const [reset] = await sql`
    SELECT pr.id, pr.user_id, pr.used, pr.expires_at
    FROM livre_auth.password_resets pr
    WHERE pr.token = ${token}
  `;

  if (!reset || reset.used || reset.expires_at < new Date()) {
    throw new Error('Token de recuperação inválido ou expirado');
  }

  const passwordHash = await hashPassword(newPassword);

  await sql.begin(async (tx) => {
    await tx`
      UPDATE livre_auth.users
      SET password_hash = ${passwordHash}, updated_at = NOW()
      WHERE id = ${reset.user_id}
    `;

    await tx`
      UPDATE livre_auth.password_resets
      SET used = TRUE
      WHERE id = ${reset.id}
    `;

    // Revogar todas as sessões do usuário
    await tx`
      UPDATE livre_auth.sessions
      SET revoked = TRUE
      WHERE user_id = ${reset.user_id}
    `;
  });
}
