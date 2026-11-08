import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { JDService } from './jd.service';
import { OutboxService } from '../outbox/outbox.service';
import {
  DatabaseService,
  JobDescriptionRepository,
  TransactionManager,
} from '../database';

describe('JDService', () => {
  let service: JDService;

  const mockClient = {
    query: jest.fn(),
    release: jest.fn(),
  };

  const mockPool = {
    connect: jest.fn().mockResolvedValue(mockClient),
    getClient: jest.fn().mockResolvedValue(mockClient),
    query: jest.fn(),
  };

  const mockOutboxService = {
    publishEvent: jest.fn().mockResolvedValue('event-id-123'),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JDService,
        { provide: DatabaseService, useValue: mockPool },
        JobDescriptionRepository,
        TransactionManager,
        { provide: OutboxService, useValue: mockOutboxService },
      ],
    }).compile();

    service = module.get<JDService>(JDService);
    jest.clearAllMocks();
    mockPool.connect.mockResolvedValue(mockClient);
    mockPool.getClient.mockResolvedValue(mockClient);
    mockClient.query.mockResolvedValue(undefined);
  });

  describe('createJobDescription', () => {
    const userId = 'user-uuid-1';
    const dto = {
      title: 'Senior Developer',
      description_text: 'We are looking for an experienced developer...',
    };

    const createdJd = {
      id: 'jd-uuid-1',
      user_id: userId,
      title: dto.title,
      description_text: dto.description_text,
      analysis_status: 'pending',
      competencies: null,
      created_at: new Date(),
    };

    it('should create a job description and write outbox event', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [createdJd] }) // INSERT
        .mockResolvedValueOnce(undefined); // COMMIT

      const result = await service.createJobDescription(userId, dto);

      expect(result).toEqual(createdJd);
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO job_descriptions'),
        [userId, dto.title, dto.description_text],
      );
      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          aggregateType: 'job_description',
          aggregateId: createdJd.id,
          eventType: 'job_description.created',
          topic: 'job_description.created',
        }),
      );
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('joins the caller transaction when a client is passed (no BEGIN/COMMIT)', async () => {
      const callerClient = {
        query: jest.fn().mockResolvedValue({ rows: [createdJd] }),
        release: jest.fn(),
      };

      const result = await service.createJobDescription(
        userId,
        dto,
        callerClient as never,
      );

      expect(result).toEqual(createdJd);
      expect(mockPool.getClient).not.toHaveBeenCalled();
      expect(callerClient.query).not.toHaveBeenCalledWith('BEGIN');
      expect(callerClient.query).not.toHaveBeenCalledWith('COMMIT');
      expect(callerClient.release).not.toHaveBeenCalled();
      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        callerClient,
        expect.objectContaining({ eventType: 'job_description.created' }),
      );
    });

    it('should rollback on error', async () => {
      mockClient.query
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockRejectedValueOnce(new Error('DB error')); // INSERT fails

      await expect(service.createJobDescription(userId, dto)).rejects.toThrow(
        'DB error',
      );

      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });
  });

  describe('getJobDescription', () => {
    it('should return job description when found', async () => {
      const jd = {
        id: 'jd-uuid-1',
        user_id: 'user-uuid-1',
        title: 'Developer',
        description_text: 'Description',
        analysis_status: 'pending',
        competencies: null,
        created_at: new Date(),
      };

      mockPool.query.mockResolvedValue({ rows: [jd] });

      const result = await service.getJobDescription('jd-uuid-1');
      expect(result).toEqual(jd);
    });

    it('should throw NotFoundException when not found', async () => {
      mockPool.query.mockResolvedValue({ rows: [] });

      await expect(service.getJobDescription('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getJobDescriptionForUser', () => {
    const jd = { id: 'jd-1', user_id: 'owner', title: 'T' };

    it('returns the JD when the access query matches', async () => {
      mockPool.query.mockResolvedValue({ rows: [jd] });
      const result = await service.getJobDescriptionForUser('jd-1', 'owner', [
        'recruiter',
      ]);
      expect(result).toEqual(jd);
      const [sql, params] = mockPool.query.mock.calls.at(-1);
      expect(sql).toContain('organization_members');
      expect(params).toEqual(['jd-1', 'owner']);
    });

    it('throws NotFound when the user has no access', async () => {
      mockPool.query.mockResolvedValue({ rows: [] });
      await expect(
        service.getJobDescriptionForUser('jd-1', 'stranger', ['candidate']),
      ).rejects.toThrow(NotFoundException);
    });

    it('lets admins read any JD without the ownership filter', async () => {
      mockPool.query.mockResolvedValue({ rows: [jd] });
      const result = await service.getJobDescriptionForUser('jd-1', 'adm', [
        'admin',
      ]);
      expect(result).toEqual(jd);
      expect(mockPool.query.mock.calls.at(-1)[1]).toEqual(['jd-1']);
    });
  });

  describe('listJobDescriptions', () => {
    it('should return all job descriptions for a user', async () => {
      const jds = [
        { id: 'jd-1', user_id: 'user-1', title: 'JD 1' },
        { id: 'jd-2', user_id: 'user-1', title: 'JD 2' },
      ];

      mockPool.query.mockResolvedValue({ rows: jds });

      const result = await service.listJobDescriptions('user-1');
      expect(result).toEqual(jds);
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE user_id = $1'),
        ['user-1'],
      );
    });
  });

  describe('handleAnalyzedEvent', () => {
    it('should update competencies and analysis_status', async () => {
      const competencies = { skills: ['TypeScript', 'Node.js'] };
      mockPool.query.mockResolvedValue({ rowCount: 1 });

      await service.handleAnalyzedEvent('jd-uuid-1', competencies);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("analysis_status = 'completed'"),
        [JSON.stringify(competencies), 'jd-uuid-1'],
      );
    });
  });
});
