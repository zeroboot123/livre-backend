import { verifyToken } from '../utils/crypto.js';
import { sql } from '../db/pool.js';

class AppError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export async function getUser(token: string) {
  const payload = await verifyToken(token);

  const [user] = await sql`
    SELECT id, email, name, email_confirmed, active, created_at
    FROM livre_auth.users
    WHERE id = ${payload.sub}
  `;

  if (!user) {
    throw new AppError('Usuário não encontrado', 404);
  }

  return user;
}
