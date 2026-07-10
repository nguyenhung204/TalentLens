import { Test, TestingModule } from '@nestjs/testing';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { CreateProfileDto } from './dto/create-profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

describe('UserController', () => {
  let controller: UserController;
  let mockUserService: {
    createProfile: jest.Mock;
    getProfile: jest.Mock;
    updateProfile: jest.Mock;
  };

  const mockUser: JwtPayload = {
    sub: 'user-123',
    email: 'test@example.com',
    roles: ['candidate'],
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
    mockUserService = {
      createProfile: jest.fn(),
      getProfile: jest.fn(),
      updateProfile: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserController],
      providers: [{ provide: UserService, useValue: mockUserService }],
    }).compile();

    controller = module.get<UserController>(UserController);
  });

  describe('POST /users/profile', () => {
    it('should create a profile for the authenticated user', async () => {
      const dto: CreateProfileDto = {
        full_name: 'John Doe',
        phone: '+1234567890',
        skills: ['TypeScript'],
        experience_years: 5,
      };
      mockUserService.createProfile.mockResolvedValue(mockProfile);

      const result = await controller.createProfile(mockUser, dto);

      expect(result).toEqual(mockProfile);
      expect(mockUserService.createProfile).toHaveBeenCalledWith(
        mockUser.sub,
        dto,
      );
    });
  });

  describe('GET /users/profile', () => {
    it('should return the profile for the authenticated user', async () => {
      mockUserService.getProfile.mockResolvedValue(mockProfile);

      const result = await controller.getProfile(mockUser);

      expect(result).toEqual(mockProfile);
      expect(mockUserService.getProfile).toHaveBeenCalledWith(mockUser.sub);
    });
  });

  describe('PATCH /users/profile', () => {
    it('should update the profile for the authenticated user', async () => {
      const dto: UpdateProfileDto = { full_name: 'Jane Doe' };
      const updated = { ...mockProfile, full_name: 'Jane Doe' };
      mockUserService.updateProfile.mockResolvedValue(updated);

      const result = await controller.updateProfile(mockUser, dto);

      expect(result.full_name).toBe('Jane Doe');
      expect(mockUserService.updateProfile).toHaveBeenCalledWith(
        mockUser.sub,
        dto,
      );
    });
  });
});
