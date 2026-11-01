import { Test, TestingModule } from '@nestjs/testing';
import { JDController } from './jd.controller';
import { JDService } from './jd.service';
import { JobDescription } from './interfaces/job-description.interface';

describe('JDController', () => {
  let controller: JDController;

  const mockJDService = {
    createJobDescription: jest.fn(),
    getJobDescriptionForUser: jest.fn(),
    listJobDescriptions: jest.fn(),
  };

  const mockUser = {
    sub: 'user-uuid-1',
    email: 'test@test.com',
    roles: ['candidate'],
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [JDController],
      providers: [{ provide: JDService, useValue: mockJDService }],
    }).compile();

    controller = module.get<JDController>(JDController);
    jest.clearAllMocks();
  });

  describe('create', () => {
    it('should call jdService.createJobDescription with user id and dto', async () => {
      const dto = {
        title: 'Senior Dev',
        description_text: 'Looking for experience...',
      };
      const expected: JobDescription = {
        id: 'jd-uuid-1',
        user_id: mockUser.sub,
        title: dto.title,
        description_text: dto.description_text,
        analysis_status: 'pending',
        competencies: null,
        created_at: new Date(),
      };

      mockJDService.createJobDescription.mockResolvedValue(expected);

      const result = await controller.create(mockUser, dto);

      expect(result).toEqual(expected);
      expect(mockJDService.createJobDescription).toHaveBeenCalledWith(
        mockUser.sub,
        dto,
      );
    });
  });

  describe('list', () => {
    it('should return all job descriptions for the user', async () => {
      const jds: JobDescription[] = [
        {
          id: 'jd-1',
          user_id: mockUser.sub,
          title: 'JD 1',
          description_text: 'Desc 1',
          analysis_status: 'pending',
          competencies: null,
          created_at: new Date(),
        },
      ];

      mockJDService.listJobDescriptions.mockResolvedValue(jds);

      const result = await controller.list(mockUser);

      expect(result).toEqual(jds);
      expect(mockJDService.listJobDescriptions).toHaveBeenCalledWith(
        mockUser.sub,
      );
    });
  });

  describe('getById', () => {
    it('should return a job description by id', async () => {
      const jd: JobDescription = {
        id: 'jd-uuid-1',
        user_id: mockUser.sub,
        title: 'Dev',
        description_text: 'Desc',
        analysis_status: 'completed',
        competencies: { skills: ['TypeScript'] },
        created_at: new Date(),
      };

      mockJDService.getJobDescriptionForUser.mockResolvedValue(jd);

      const result = await controller.getById(mockUser, 'jd-uuid-1');

      expect(result).toEqual(jd);
      expect(mockJDService.getJobDescriptionForUser).toHaveBeenCalledWith(
        'jd-uuid-1',
        mockUser.sub,
        mockUser.roles,
      );
    });
  });
});
