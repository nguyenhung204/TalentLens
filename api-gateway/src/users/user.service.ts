import {
  Injectable,
  ConflictException,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { Pool } from 'pg';
import { CreateProfileDto } from './dto/create-profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Profile } from './interfaces/profile.interface';
import { PG_POOL } from './pg.provider';

@Injectable()
export class UserService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async createProfile(
    userId: string,
    dto: CreateProfileDto,
  ): Promise<Profile> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Check if profile already exists for this user
      const existing = await client.query(
        'SELECT id FROM profiles WHERE user_id = $1',
        [userId],
      );
      if (existing.rows.length > 0) {
        throw new ConflictException('Profile already exists for this user');
      }

      const result = await client.query(
        `INSERT INTO profiles (user_id, full_name, phone, bio, skills, experience_years)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          userId,
          dto.full_name,
          dto.phone ?? null,
          dto.bio ?? null,
          dto.skills ?? null,
          dto.experience_years ?? null,
        ],
      );

      const profile = result.rows[0] as Profile;

      // Write profile change event to outbox
      await client.query(
        `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, topic, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          'profile',
          profile.id,
          'user.profile.changed',
          'user.profile.changed',
          JSON.stringify({
            userId,
            profileId: profile.id,
            action: 'created',
            fields: {
              full_name: profile.full_name,
              phone: profile.phone,
              bio: profile.bio,
              skills: profile.skills,
              experience_years: profile.experience_years,
            },
            timestamp: new Date().toISOString(),
          }),
        ],
      );

      await client.query('COMMIT');
      return profile;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getProfile(userId: string): Promise<Profile> {
    const result = await this.pool.query(
      'SELECT * FROM profiles WHERE user_id = $1',
      [userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('Profile not found');
    }

    return result.rows[0] as Profile;
  }

  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<Profile> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Verify profile exists
      const existing = await client.query(
        'SELECT * FROM profiles WHERE user_id = $1',
        [userId],
      );
      if (existing.rows.length === 0) {
        throw new NotFoundException('Profile not found');
      }

      // Build dynamic SET clause for partial updates
      const fields: string[] = [];
      const values: unknown[] = [];
      let paramIndex = 1;

      if (dto.full_name !== undefined) {
        fields.push(`full_name = $${paramIndex++}`);
        values.push(dto.full_name);
      }
      if (dto.phone !== undefined) {
        fields.push(`phone = $${paramIndex++}`);
        values.push(dto.phone);
      }
      if (dto.bio !== undefined) {
        fields.push(`bio = $${paramIndex++}`);
        values.push(dto.bio);
      }
      if (dto.skills !== undefined) {
        fields.push(`skills = $${paramIndex++}`);
        values.push(dto.skills);
      }
      if (dto.experience_years !== undefined) {
        fields.push(`experience_years = $${paramIndex++}`);
        values.push(dto.experience_years);
      }

      if (fields.length === 0) {
        return existing.rows[0] as Profile;
      }

      fields.push(`updated_at = NOW()`);
      values.push(userId);

      const result = await client.query(
        `UPDATE profiles SET ${fields.join(', ')} WHERE user_id = $${paramIndex} RETURNING *`,
        values,
      );

      const profile = result.rows[0] as Profile;

      // Write profile change event to outbox
      const updatedFields: Record<string, unknown> = {};
      if (dto.full_name !== undefined) updatedFields.full_name = dto.full_name;
      if (dto.phone !== undefined) updatedFields.phone = dto.phone;
      if (dto.bio !== undefined) updatedFields.bio = dto.bio;
      if (dto.skills !== undefined) updatedFields.skills = dto.skills;
      if (dto.experience_years !== undefined)
        updatedFields.experience_years = dto.experience_years;

      await client.query(
        `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, topic, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          'profile',
          profile.id,
          'user.profile.changed',
          'user.profile.changed',
          JSON.stringify({
            userId,
            profileId: profile.id,
            action: 'updated',
            fields: updatedFields,
            timestamp: new Date().toISOString(),
          }),
        ],
      );

      await client.query('COMMIT');
      return profile;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
