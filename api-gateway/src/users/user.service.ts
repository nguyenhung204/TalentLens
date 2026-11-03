import {
  Injectable,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CreateProfileDto } from './dto/create-profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Profile } from './interfaces/profile.interface';
import { UserRepository, TransactionManager } from '../database';
import type { ProfileRow } from '../database/repositories/user.repository';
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

      const profile = (await this.users.insertProfile(client, {
        userId,
        fullName: dto.full_name,
        phone: dto.phone ?? null,
        bio: dto.bio ?? null,
        skills: dto.skills ?? null,
        experienceYears: dto.experience_years ?? null,
      })) as Profile;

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

      const fields: Partial<ProfileRow> = {};
      if (dto.full_name !== undefined) fields.full_name = dto.full_name;
      if (dto.phone !== undefined) fields.phone = dto.phone;
      if (dto.bio !== undefined) fields.bio = dto.bio;
      if (dto.skills !== undefined) fields.skills = dto.skills;
      if (dto.experience_years !== undefined)
        fields.experience_years = dto.experience_years;

      if (!Object.keys(fields).length) return existing;

      const profile = (await this.users.updateProfile(
        userId,
        fields,
        client,
      )) as Profile;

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
