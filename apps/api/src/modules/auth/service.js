import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from '../../errors.js';
import { hashPassword, verifyPassword } from './passwords.js';

export const SESSION_DAYS = 7;

const hashToken = (token) => createHash('sha256').update(token).digest();
const publicUser = ({ id, email, name, role, isStaff }) => ({ id, email, name, role, isStaff });
const IS_STAFF = 'EXISTS (SELECT 1 FROM event_staff es WHERE es.user_id = u.id) AS "isStaff"';

// Checked when the email is unknown, so both failures take about the same time.
const dummyHash = hashPassword(randomBytes(16).toString('hex'));

export async function createUser(db, { email, password, name, role }) {
  const passwordHash = await hashPassword(password);
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, name, role, false AS "isStaff"`,
    [email, passwordHash, name, role],
  );
  if (!rows[0]) throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
  return rows[0];
}

export async function checkLogin(db, { email, password }) {
  const { rows } = await db.query(`SELECT u.*, ${IS_STAFF} FROM users u WHERE u.email = $1 AND NOT u.is_simulated`, [email]);
  const matches = await verifyPassword(password, rows[0]?.password_hash ?? (await dummyHash));
  if (!rows[0] || !matches) throw new ApiError(401, 'WRONG_LOGIN', 'Wrong email or password');
  return publicUser(rows[0]);
}

/** @returns {Promise<string>} the token for the cookie. Only its hash is stored. */
export async function startSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, SESSION_DAYS],
  );
  return token;
}

export async function endSession(db, token) {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

export async function findUserByToken(db, token) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.name, u.role, ${IS_STAFF}
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}
