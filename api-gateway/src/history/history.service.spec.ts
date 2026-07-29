import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { HistoryService } from './history.service';

describe('HistoryService', () => {
  let service: HistoryService;
  let mockPool: {
    query: jest.Mock;
  };

  beforeEach(() => {
    mockPool = {
      query: jest.fn(),
    };
    service = new HistoryService(mockPool as any);
  });

  describe('getHistory', () => {
    it('should return paginated interview sessions for the user', async () => {
      const userId = 'user-123';
      const page = 1;
      const pageSize = 10;

      mockPool.query
        .mockResolvedValueOnce({ rows: [{ total: '25' }] }) // count query
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'session-1',
              job_description_id: 'jd-1',
              cv_document_id: 'cv-1',
              status: 'completed',
              started_at: new Date('2024-01-01'),
              completed_at: new Date('2024-01-01'),
              duration_seconds: 1800,
              overall_score: 7.5,
              created_at: new Date('2024-01-01'),
            },
            {
              id: 'session-2',
              job_description_id: 'jd-2',
              cv_document_id: null,
              status: 'created',
              started_at: null,
              completed_at: null,
              duration_seconds: null,
              overall_score: null,
              created_at: new Date('2024-01-02'),
            },
          ],
        });

      const result = await service.getHistory(userId, page, pageSize);

      expect(result.total).toBe(25);
      expect(result.page).toBe(1);
      expect(result.pageSize).toBe(10);
      expect(result.totalPages).toBe(3);
      expect(result.items).toHaveLength(2);
      expect(result.items[0].id).toBe('session-1');

      // Verify COUNT query
      expect(mockPool.query).toHaveBeenNthCalledWith(
        1,
        'SELECT COUNT(*) AS total FROM interview_sessions WHERE user_id = $1',
        [userId],
      );

      // Verify items query with ORDER BY created_at DESC
      expect(mockPool.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('ORDER BY created_at DESC'),
        [userId, pageSize, 0],
      );
    });

    it('should calculate correct offset for page > 1', async () => {
      const userId = 'user-123';
      const page = 3;
      const pageSize = 5;

      mockPool.query
        .mockResolvedValueOnce({ rows: [{ total: '20' }] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await service.getHistory(userId, page, pageSize);

      expect(result.page).toBe(3);
      expect(result.totalPages).toBe(4);

      // offset = (3-1) * 5 = 10
      expect(mockPool.query).toHaveBeenNthCalledWith(
        2,
        expect.any(String),
        [userId, pageSize, 10],
      );
    });

    it('should return empty items when no sessions exist', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ total: '0' }] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await service.getHistory('user-123', 1, 10);

      expect(result.total).toBe(0);
      expect(result.items).toHaveLength(0);
      expect(result.totalPages).toBe(0);
    });

    it('should return totalPages = 1 when total <= pageSize', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ total: '5' }] })
        .mockResolvedValueOnce({ rows: Array(5).fill({ id: 'x' }) });

      const result = await service.getHistory('user-123', 1, 10);

      expect(result.totalPages).toBe(1);
    });
  });

  describe('getSessionDetail', () => {
    it('should return session detail with QA entries', async () => {
      const userId = 'user-123';
      const sessionId = 'session-1';

      mockPool.query
        .mockResolvedValueOnce({
          rows: [
            {
              id: sessionId,
              user_id: userId,
              job_description_id: 'jd-1',
              cv_document_id: 'cv-1',
              status: 'completed',
              started_at: new Date('2024-01-01'),
              completed_at: new Date('2024-01-01'),
              duration_seconds: 1800,
              overall_score: 8.0,
              summary: { overall: 'Good performance' },
              created_at: new Date('2024-01-01'),
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'qa-1',
              question_index: 0,
              question_text: 'Tell me about yourself',
              answer_text: 'I am a developer...',
              answer_audio_path: null,
              score: 8.5,
              feedback: { strengths: ['clear communication'] },
              created_at: new Date('2024-01-01'),
            },
            {
              id: 'qa-2',
              question_index: 1,
              question_text: 'Describe a challenge',
              answer_text: 'Once I had to...',
              answer_audio_path: '/audio/path.wav',
              score: 7.0,
              feedback: { weaknesses: ['could be more specific'] },
              created_at: new Date('2024-01-01'),
            },
          ],
        });

      const result = await service.getSessionDetail(userId, sessionId);

      expect(result.id).toBe(sessionId);
      expect(result.user_id).toBe(userId);
      expect(result.overall_score).toBe(8.0);
      expect(result.summary).toEqual({ overall: 'Good performance' });
      expect(result.questions).toHaveLength(2);
      expect(result.questions[0].question_index).toBe(0);
      expect(result.questions[1].question_index).toBe(1);
    });

    it('should scrub proctor_signals from feedback for session owner', async () => {
      const userId = 'user-123';
      const sessionId = 'session-1';

      mockPool.query
        .mockResolvedValueOnce({
          rows: [
            {
              id: sessionId,
              user_id: userId,
              job_description_id: 'jd-1',
              status: 'completed',
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'qa-1',
              question_index: 0,
              question_text: 'Q',
              answer_text: 'A',
              score: 8,
              feedback: {
                strengths: ['clear'],
                proctor_signals: {
                  cadence: { wpm: 165, is_scripted_flag: true },
                },
                integrity: { cadence: { wpm: 165 } },
              },
            },
          ],
        });

      const result = await service.getSessionDetail(userId, sessionId);
      expect(result.questions[0].feedback).toEqual({ strengths: ['clear'] });
      expect(result.questions[0].feedback).not.toHaveProperty('proctor_signals');
      expect(result.questions[0].feedback).not.toHaveProperty('integrity');
    });

    it('should retain proctor_signals for HR org member (non-owner)', async () => {
      const ownerId = 'candidate-1';
      const hrId = 'hr-1';
      const sessionId = 'session-1';

      mockPool.query
        .mockResolvedValueOnce({
          rows: [
            {
              id: sessionId,
              user_id: ownerId,
              campaign_id: 'camp-1',
              status: 'completed',
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'qa-1',
              question_index: 0,
              feedback: {
                strengths: ['clear'],
                proctor_signals: {
                  cadence: { wpm: 165, is_scripted_flag: true },
                },
              },
            },
          ],
        });

      const result = await service.getSessionDetail(hrId, sessionId);
      expect(result.questions[0].feedback).toHaveProperty('proctor_signals');
      expect(
        (result.questions[0].feedback as Record<string, unknown>).proctor_signals,
      ).toEqual({ cadence: { wpm: 165, is_scripted_flag: true } });
    });

    it('should throw NotFoundException when session does not exist', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      await expect(
        service.getSessionDetail('user-123', 'nonexistent-session'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException when session belongs to another user', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });

      await expect(
        service.getSessionDetail('other-user', 'session-1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
