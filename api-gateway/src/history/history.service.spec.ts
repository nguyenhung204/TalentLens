import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { HistoryService } from './history.service';

describe('HistoryService', () => {
  let service: HistoryService;
  const sessions = {
    countByUser: jest.fn(),
    findByUser: jest.fn(),
    findDetailWithAccess: jest.fn(),
    exists: jest.fn(),
  };
  const qa = { findBySession: jest.fn() };

  beforeEach(() => {
    jest.resetAllMocks();
    service = new HistoryService(sessions as any, qa as any);
  });

  it('returns a paginated session history through the repository contract', async () => {
    const rows = [{ id: 'session-1', status: 'completed' }];
    sessions.countByUser.mockResolvedValue(25);
    sessions.findByUser.mockResolvedValue(rows);

    await expect(service.getHistory('user-123', 3, 10)).resolves.toEqual({
      items: rows,
      total: 25,
      page: 3,
      pageSize: 10,
      totalPages: 3,
    });
    expect(sessions.countByUser).toHaveBeenCalledWith('user-123');
    expect(sessions.findByUser).toHaveBeenCalledWith('user-123', 10, 20);
  });

  it('returns zero pages for an empty history', async () => {
    sessions.countByUser.mockResolvedValue(0);
    sessions.findByUser.mockResolvedValue([]);

    await expect(service.getHistory('user-123', 1, 10)).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 10,
      totalPages: 0,
    });
  });

  it('returns a session and QA entries for its owner, without private proctor data', async () => {
    sessions.findDetailWithAccess.mockResolvedValue({
      id: 'session-1',
      user_id: 'candidate-1',
      status: 'completed',
    });
    qa.findBySession.mockResolvedValue([
      {
        id: 'qa-1',
        question_index: 0,
        feedback: {
          strengths: ['clear'],
          integrity: { cadence: { wpm: 165 } },
          proctor_signals: { cadence: { is_scripted_flag: true } },
        },
      },
    ]);

    const result = await service.getSessionDetail('candidate-1', 'session-1');

    expect(qa.findBySession).toHaveBeenCalledWith('session-1');
    expect(result.questions[0].feedback).toEqual({ strengths: ['clear'] });
  });

  it('retains full QA feedback for an authorised HR member', async () => {
    sessions.findDetailWithAccess.mockResolvedValue({
      id: 'session-1',
      user_id: 'candidate-1',
    });
    qa.findBySession.mockResolvedValue([
      { question_index: 0, feedback: { proctor_signals: { cadence: {} } } },
    ]);

    const result = await service.getSessionDetail('hr-1', 'session-1');

    expect(result.questions[0].feedback).toEqual({
      proctor_signals: { cadence: {} },
    });
  });

  it('distinguishes an unknown session from an inaccessible one', async () => {
    sessions.findDetailWithAccess.mockResolvedValue(null);
    sessions.exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(
      service.getSessionDetail('user-1', 'missing'),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.getSessionDetail('user-1', 'forbidden'),
    ).rejects.toThrow(ForbiddenException);
  });
});
