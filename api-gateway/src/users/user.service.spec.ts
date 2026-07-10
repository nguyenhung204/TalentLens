import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { UserService } from './user.service';
import { PG_POOL } from './pg.provider';
import { CreateProfileDto } from './dto/create-profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';

describe('UserService', () => {
  let service: UserService;
  let mockClient: {
    query: jest.Mock;
    release: jest.Mock;
  };
  let mockPool: {
    connect: jest.Mock;
    query: jest.Mock;
  };

  const mockProfile = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    user_id: 'user-123',
    full_name: 'John Doe',
    phone: '+1234567890',
    bio: 'Software engineer',
    skills: ['TypeScript', 'Node.js'],
    experience_years: 5,
    created_at: new Date('2024-01-01'),
    updated_at: new Date('2024-01-01'),
  };

  beforeEach(async () => {
    mockClient = {
      query: jest.fn(),
      release: jest.fn(),
    };

    mockPool = {
      connect: jest.fn().mockResolvedValue(mockClient),
      query: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: PG_POOL, useValue: mockPool },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  describe('createProfile', () => {
    const userId = 'user-123';
    const dto: CreateProfileDto = {
      full_name: 'John Doe',
      phone: '+1234567890',
      bio: 'Software engineer',
      skills: ['TypeScript', 'Node.js'],
      experience_years: 5,
    };

    it('should create a profile and write outbox event', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [] }) // check existing
        .mockResolvedValueOnce({ rows: [mockProfile] }) // INSERT profile
        .mockResolvedValueOnce(undefined) // INSERT outbox event
        .mockResolvedValueOnce(undefined); // COMMIT

      const result = await service.createProfile(userId, dto);

      expect(result).toEqual(mockProfile);
      expect(mockClient.query).toHaveBeenCalledTimes(5);

      // Verify outbox event was written
      const outboxCall = mockClient.query.mock.calls[3];
      expect(outboxCall[0]).toContain('INSERT INTO outbox_events');
      expect(outboxCall[1][2]).toBe('user.profile.changed');
      expect(outboxCall[1][3]).toBe('user.profile.changed');

      const payload = JSON.parse(outboxCall[1][4]);
      expect(payload.action).toBe('created');
      expect(payload.userId).toBe(userId);

      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should throw ConflictException if profile already exists', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'existing' }] }); // check existing

      await expect(service.createProfile(userId, dto)).rejects.toThrow(
        ConflictException,
      );

      // Verify rollback was called
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('should create profile with minimal data (only full_name)', async () => {
      const minimalDto: CreateProfileDto = { full_name: 'Jane' };
      const minimalProfile = {
        ...mockProfile,
        full_name: 'Jane',
        phone: null,
        bio: null,
        skills: null,
        experience_years: null,
      };

      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [] }) // check existing
        .mockResolvedValueOnce({ rows: [minimalProfile] }) // INSERT
        .mockResolvedValueOnce(undefined) // outbox
        .mockResolvedValueOnce(undefined); // COMMIT

      const result = await service.createProfile(userId, minimalDto);
      expect(result.full_name).toBe('Jane');
      expect(result.phone).toBeNull();
    });
  });

  describe('getProfile', () => {
    const userId = 'user-123';

    it('should return the profile for the given user', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [mockProfile] });

      const result = await service.getProfile(userId);
      expect(result).toEqual(mockProfile);
      expect(mockPool.query).toHaveBeenCalledWith(
        'SELECT * FROM profiles WHERE user_id = $1',
        [userId],
      );
    });

    it('should throw NotFoundException if profile does not exist', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });

      await expect(service.getProfile(userId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateProfile', () => {
    const userId = 'user-123';

    it('should update specified fields and write outbox event', async () => {
      const dto: UpdateProfileDto = {
        full_name: 'Jane Doe',
        experience_years: 10,
      };
      const updatedProfile = {
        ...mockProfile,
        full_name: 'Jane Doe',
        experience_years: 10,
      };

      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [mockProfile] }) // SELECT existing
        .mockResolvedValueOnce({ rows: [updatedProfile] }) // UPDATE
        .mockResolvedValueOnce(undefined) // outbox
        .mockResolvedValueOnce(undefined); // COMMIT

      const result = await service.updateProfile(userId, dto);

      expect(result.full_name).toBe('Jane Doe');
      expect(result.experience_years).toBe(10);

      // Verify outbox event
      const outboxCall = mockClient.query.mock.calls[3];
      const payload = JSON.parse(outboxCall[1][4]);
      expect(payload.action).toBe('updated');
      expect(payload.fields).toEqual({
        full_name: 'Jane Doe',
        experience_years: 10,
      });
    });

    it('should throw NotFoundException if profile does not exist', async () => {
      const dto: UpdateProfileDto = { full_name: 'Jane' };

      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [] }); // SELECT existing

      await expect(service.updateProfile(userId, dto)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });

    it('should return existing profile when no fields provided', async () => {
      const dto: UpdateProfileDto = {};

      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [mockProfile] }) // SELECT existing
        .mockResolvedValueOnce(undefined); // COMMIT

      const result = await service.updateProfile(userId, dto);
      expect(result).toEqual(mockProfile);
    });
  });
});
