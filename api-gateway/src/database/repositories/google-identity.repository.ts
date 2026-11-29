import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import type { UserRow } from './user.repository';

export interface GoogleIdentityRow {
  user_id: string;
  google_sub: string;
  email: string;
}

/** Link between a platform user and a Google account (migration 58). */
@Injectable()
export class GoogleIdentityRepository extends BaseRepository {
  /** The user a Google subject is linked to (identity, not email, decides). */
  async findUserByGoogleSub(googleSub: string): Promise<UserRow | null> {
    return this.queryOne<UserRow>(
      `SELECT u.id, u.email, u.roles, u.disabled_at
         FROM user_google_identities g
         JOIN users u ON u.id = g.user_id
        WHERE g.google_sub = $1`,
      [googleSub],
    );
  }

  async findByUserId(userId: string): Promise<GoogleIdentityRow | null> {
    return this.queryOne<GoogleIdentityRow>(
      `SELECT user_id, google_sub, email
         FROM user_google_identities WHERE user_id = $1`,
      [userId],
    );
  }

  /** Throws a unique violation (23505) when the sub or the user is taken. */
  async link(
    input: { userId: string; googleSub: string; email: string },
    client?: PoolClient,
  ): Promise<void> {
    const sql = `INSERT INTO user_google_identities (user_id, google_sub, email)
                 VALUES ($1, $2, $3)`;
    const values = [input.userId, input.googleSub, input.email];
    if (client) await this.queryWith(client, sql, values);
    else await this.query(sql, values);
  }

  async touchLastLogin(googleSub: string): Promise<void> {
    await this.query(
      `UPDATE user_google_identities SET last_login_at = NOW()
        WHERE google_sub = $1`,
      [googleSub],
    );
  }
}
