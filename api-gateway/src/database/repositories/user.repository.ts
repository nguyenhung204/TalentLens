import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  roles: string[];
  /** Account lock (migration 57); null = active. */
  disabled_at?: Date | null;
  last_login_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProfileRow {
  id: string;
  user_id: string;
  full_name: string;
  phone: string | null;
  bio: string | null;
  skills: string[] | null;
  experience_years: number | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * UserRepository — users + profiles tables.
 */
/** Profile columns `updateProfile` may set (identifier allowlist). */
const UpdateProfileColumns = new Set([
  'full_name',
  'phone',
  'bio',
  'skills',
  'experience_years',
]);

@Injectable()
export class UserRepository extends BaseRepository {
  async findByEmail(email: string): Promise<UserRow | null> {
    return this.queryOne<UserRow>('SELECT * FROM users WHERE email = $1', [
      email,
    ]);
  }

  async findById(userId: string): Promise<UserRow | null> {
    return this.queryOne<UserRow>(
      'SELECT id, email, roles, disabled_at FROM users WHERE id = $1',
      [userId],
    );
  }

  /** Lock state + roles inside a tx; FOR SHARE blocks a concurrent lock/role write. */
  async findAuthStateForShare(
    client: PoolClient,
    userId: string,
  ): Promise<{ roles: string[]; disabled_at: Date | null } | null> {
    return this.queryOneWith(
      client,
      'SELECT roles, disabled_at FROM users WHERE id = $1 FOR SHARE',
      [userId],
    );
  }

  /** Best-effort login stamp (callers ignore failures). */
  async touchLastLogin(userId: string): Promise<void> {
    await this.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [
      userId,
    ]);
  }

  async findEmailById(userId: string): Promise<string | null> {
    const row = await this.queryOne<{ email: string }>(
      `SELECT email FROM users WHERE id = $1`,
      [userId],
    );
    return row?.email ?? null;
  }

  /** Case-insensitive lookup returning id + email only. */
  async findIdentityByEmailInsensitive(
    email: string,
  ): Promise<{ id: string; email: string } | null> {
    return this.queryOne<{ id: string; email: string }>(
      `SELECT id, email FROM users WHERE lower(email) = lower($1)`,
      [email],
    );
  }

  async emailExists(email: string): Promise<boolean> {
    const row = await this.queryOne<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );
    return !!row;
  }

  async createUser(
    input: { email: string; passwordHash: string; roles: string[] },
    client?: PoolClient,
  ): Promise<UserRow> {
    const sql = `INSERT INTO users (email, password_hash, roles) VALUES ($1, $2, $3) RETURNING *`;
    const values = [input.email, input.passwordHash, input.roles];
    const result = client
      ? await this.queryWith<UserRow>(client, sql, values)
      : await this.query<UserRow>(sql, values);
    return result.rows[0];
  }

  async createProfile(
    input: { userId: string; fullName: string },
    client?: PoolClient,
  ): Promise<void> {
    const sql = 'INSERT INTO profiles (user_id, full_name) VALUES ($1, $2)';
    if (client) {
      await this.queryWith(client, sql, [input.userId, input.fullName]);
    } else {
      await this.query(sql, [input.userId, input.fullName]);
    }
  }

  async updatePasswordHash(
    userId: string,
    passwordHash: string,
    client?: PoolClient,
  ): Promise<void> {
    const sql =
      'UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1';
    if (client) await this.queryWith(client, sql, [userId, passwordHash]);
    else await this.query(sql, [userId, passwordHash]);
  }

  /** Locks the row and returns its current state (role / lock re-check). */
  async findForUpdateByEmail(
    client: PoolClient,
    email: string,
  ): Promise<UserRow | null> {
    return this.queryOneWith<UserRow>(
      client,
      `SELECT id, email, roles, disabled_at FROM users
        WHERE lower(email) = lower($1) FOR UPDATE`,
      [email],
    );
  }

  async findProfile(userId: string): Promise<ProfileRow | null> {
    return this.queryOne<ProfileRow>(
      'SELECT * FROM profiles WHERE user_id = $1',
      [userId],
    );
  }

  async profileExists(userId: string): Promise<boolean> {
    const row = await this.queryOne<{ id: string }>(
      'SELECT id FROM profiles WHERE user_id = $1',
      [userId],
    );
    return !!row;
  }

  async insertProfile(
    client: PoolClient,
    input: {
      userId: string;
      fullName: string;
      phone: string | null;
      bio: string | null;
      skills: string[] | null;
      experienceYears: number | null;
    },
  ): Promise<ProfileRow> {
    const result = await this.queryWith<ProfileRow>(
      client,
      `INSERT INTO profiles (user_id, full_name, phone, bio, skills, experience_years)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        input.userId,
        input.fullName,
        input.phone,
        input.bio,
        input.skills,
        input.experienceYears,
      ],
    );
    return result.rows[0];
  }

  async updateProfile(
    userId: string,
    fields: Partial<ProfileRow>,
    client?: PoolClient,
  ): Promise<ProfileRow | null> {
    const updates: string[] = [];
    const values: unknown[] = [];
    let idx = 1;
    for (const [key, val] of Object.entries(fields)) {
      if (
        key === 'user_id' ||
        key === 'id' ||
        key === 'created_at' ||
        val === undefined
      )
        continue;
      if (!UpdateProfileColumns.has(key)) {
        throw new Error(`Unsupported profile column: ${key}`);
      }
      updates.push(`${key} = $${idx}`);
      values.push(val);
      idx++;
    }
    if (!updates.length) return this.findProfile(userId);
    values.push(userId);
    const sql = `UPDATE profiles SET ${updates.join(', ')}, updated_at = NOW() WHERE user_id = $${idx} RETURNING *`;
    const result = client
      ? await this.queryWith<ProfileRow>(client, sql, values)
      : await this.query<ProfileRow>(sql, values);
    return result.rows[0] ?? null;
  }

  /** Add a role to a user if not already present. */
  async addRole(
    userId: string,
    role: string,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `UPDATE users SET roles = array_append(roles, $2) WHERE id = $1 AND NOT ($2 = ANY(roles))`;
    if (client) {
      await this.queryWith(client, sql, [userId, role]);
    } else {
      await this.query(sql, [userId, role]);
    }
  }

  /** Link unattached candidate records to a registered user account by matching email. */
  async linkCandidateByEmail(
    userId: string,
    email: string,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `UPDATE candidates SET user_id = $1 WHERE LOWER(email) = LOWER($2) AND user_id IS NULL`;
    if (client) {
      await this.queryWith(client, sql, [userId, email]);
    } else {
      await this.query(sql, [userId, email]);
    }
  }
}
