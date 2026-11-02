import { ConflictException, NotFoundException } from '@nestjs/common';
import { UserService } from './user.service';

describe('UserService', () => {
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
  const client = { query: jest.fn() };
  const users = {
    profileExists: jest.fn(),
    findProfile: jest.fn(),
    insertProfile: jest.fn(),
    updateProfile: jest.fn(),
  };
  const tx = {
    execute: jest.fn(
      async (work: (dbClient: typeof client) => Promise<unknown>) =>
        work(client),
    ),
  };
  const outbox = { publishEvent: jest.fn() };
  let service: UserService;

  beforeEach(() => {
    jest.resetAllMocks();
    tx.execute.mockImplementation(async (work) => work(client));
    service = new UserService(users as any, tx as any, outbox as any);
  });

  it('creates a profile and records its domain event in the same unit of work', async () => {
    users.profileExists.mockResolvedValue(false);
    users.insertProfile.mockResolvedValue(mockProfile);

    await expect(
      service.createProfile('user-123', { full_name: 'John Doe' }),
    ).resolves.toEqual(mockProfile);
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(outbox.publishEvent).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        aggregateId: mockProfile.id,
        eventType: 'user.profile.changed',
        topic: 'user.profile.changed',
      }),
    );
  });

  it('rejects profile creation when one already exists', async () => {
    users.profileExists.mockResolvedValue(true);

    await expect(
      service.createProfile('user-123', { full_name: 'John Doe' }),
    ).rejects.toThrow(ConflictException);
    expect(users.insertProfile).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });

  it('gets a profile through UserRepository', async () => {
    users.findProfile.mockResolvedValue(mockProfile);

    await expect(service.getProfile('user-123')).resolves.toEqual(mockProfile);
    expect(users.findProfile).toHaveBeenCalledWith('user-123');
  });

  it('throws when the requested profile does not exist', async () => {
    users.findProfile.mockResolvedValue(null);

    await expect(service.getProfile('user-123')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('updates changed fields and records only those fields in the event', async () => {
    const updated = {
      ...mockProfile,
      full_name: 'Jane Doe',
      experience_years: 10,
    };
    users.findProfile.mockResolvedValue(mockProfile);
    users.updateProfile.mockResolvedValue(updated);

    await expect(
      service.updateProfile('user-123', {
        full_name: 'Jane Doe',
        experience_years: 10,
      }),
    ).resolves.toEqual(updated);
    expect(users.updateProfile).toHaveBeenCalledWith(
      'user-123',
      { full_name: 'Jane Doe', experience_years: 10 },
      client,
    );
    expect(outbox.publishEvent).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        payload: expect.objectContaining({
          action: 'updated',
          fields: { full_name: 'Jane Doe', experience_years: 10 },
        }),
      }),
    );
  });

  it('does not write when an update contains no fields', async () => {
    users.findProfile.mockResolvedValue(mockProfile);

    await expect(service.updateProfile('user-123', {})).resolves.toEqual(
      mockProfile,
    );
    expect(users.updateProfile).not.toHaveBeenCalled();
    expect(outbox.publishEvent).not.toHaveBeenCalled();
  });
});
