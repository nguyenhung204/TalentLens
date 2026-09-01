import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CreateProfileDto } from './dto/create-profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Profile } from './interfaces/profile.interface';
import { UserRepository, TransactionManager } from '../database';
import { OutboxService } from '../outbox';

@Injectable()
export class UserService {
  constructor(
    private readonly users: UserRepository,
    private readonly tx: TransactionManager,
    private readonly outbox: OutboxService,
  ) {}

  async createProfile(userId: string, dto: CreateProfileDto): Promise<Profile> {
    return this.tx.execute(async (client) => {
      if (await this.users.profileExists(userId)) {
        throw new ConflictException('Profile already exists for this user');
      }

      const result = await client.query(
        `INSERT INTO profiles (user_id, full_name, phone, bio, skills, experience_years)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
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

      await this.outbox.publishEvent(client, {
        aggregateType: 'profile',
        aggregateId: profile.id,
        eventType: 'user.profile.changed',
        topic: 'user.profile.changed',
        payload: {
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
        },
      });

      return profile;
    });
  }

  async getProfile(userId: string): Promise<Profile> {
    const profile = await this.users.findProfile(userId);
    if (!profile) throw new NotFoundException('Profile not found');
    return profile;
  }

  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<Profile> {
    return this.tx.execute(async (client) => {
      const existing = await this.users.findProfile(userId);
      if (!existing) throw new NotFoundException('Profile not found');

      // Build dynamic SET clause
      const fields: string[] = [];
      const values: unknown[] = [];
      let idx = 1;

      if (dto.full_name !== undefined) {
        fields.push(`full_name = $${idx++}`);
        values.push(dto.full_name);
      }
      if (dto.phone !== undefined) {
        fields.push(`phone = $${idx++}`);
        values.push(dto.phone);
      }
      if (dto.bio !== undefined) {
        fields.push(`bio = $${idx++}`);
        values.push(dto.bio);
      }
      if (dto.skills !== undefined) {
        fields.push(`skills = $${idx++}`);
        values.push(dto.skills);
      }
      if (dto.experience_years !== undefined) {
        fields.push(`experience_years = $${idx++}`);
        values.push(dto.experience_years);
      }

      if (!fields.length) return existing;

      fields.push('updated_at = NOW()');
      values.push(userId);

      const result = await client.query(
        `UPDATE profiles SET ${fields.join(', ')} WHERE user_id = $${idx} RETURNING *`,
        values,
      );
      const profile = result.rows[0] as Profile;

      const updatedFields: Record<string, unknown> = {};
      if (dto.full_name !== undefined) updatedFields.full_name = dto.full_name;
      if (dto.phone !== undefined) updatedFields.phone = dto.phone;
      if (dto.bio !== undefined) updatedFields.bio = dto.bio;
      if (dto.skills !== undefined) updatedFields.skills = dto.skills;
      if (dto.experience_years !== undefined)
        updatedFields.experience_years = dto.experience_years;

      await this.outbox.publishEvent(client, {
        aggregateType: 'profile',
        aggregateId: profile.id,
        eventType: 'user.profile.changed',
        topic: 'user.profile.changed',
        payload: {
          userId,
          profileId: profile.id,
          action: 'updated',
          fields: updatedFields,
          timestamp: new Date().toISOString(),
        },
      });

      return profile;
    });
  }
}
