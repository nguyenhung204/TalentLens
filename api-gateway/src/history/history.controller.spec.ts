import { HistoryController } from './history.controller';
import { HistoryService } from './history.service';
import { NotFoundException } from '@nestjs/common';

describe('HistoryController', () => {
  let controller: HistoryController;
  let mockHistoryService: {
    getHistory: jest.Mock;
    getSessionDetail: jest.Mock;
  };

  const mockUser = { sub: 'user-123', email: 'test@test.com', roles: ['candidate'] };

  beforeEach(() => {
    mockHistoryService = {
      getHistory: jest.fn(),
      getSessionDetail: jest.fn(),
    };
    controller = new HistoryController(mockHistoryService as any);
  });

  describe('getHistory', () => {
    it('should return paginated history for authenticated user', async () => {
      const paginatedResult = {
        items: [{ id: 'session-1', status: 'completed' }],
        total: 1,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      };

      mockHistoryService.getHistory.mockResolvedValue(paginatedResult);

      const result = await controller.getHistory(mockUser as any, {
        page: 1,
        pageSize: 10,
      });

      expect(result).toEqual(paginatedResult);
      expect(mockHistoryService.getHistory).toHaveBeenCalledWith(
        'user-123',
        1,
        10,
      );
    });

    it('should use default pagination values', async () => {
      const paginatedResult = {
        items: [],
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 0,
      };

      mockHistoryService.getHistory.mockResolvedValue(paginatedResult);

      await controller.getHistory(mockUser as any, { page: 1, pageSize: 10 });

      expect(mockHistoryService.getHistory).toHaveBeenCalledWith(
        'user-123',
        1,
        10,
      );
    });

    it('should pass custom page and pageSize', async () => {
      mockHistoryService.getHistory.mockResolvedValue({
        items: [],
        total: 0,
        page: 3,
        pageSize: 25,
        totalPages: 0,
      });

      await controller.getHistory(mockUser as any, { page: 3, pageSize: 25 });

      expect(mockHistoryService.getHistory).toHaveBeenCalledWith(
        'user-123',
        3,
        25,
      );
    });
  });

  describe('getSessionDetail', () => {
    it('should return session detail for authenticated user', async () => {
      const sessionDetail = {
        id: 'session-1',
        user_id: 'user-123',
        status: 'completed',
        questions: [
          { id: 'qa-1', question_text: 'Question 1', score: 8.0 },
        ],
      };

      mockHistoryService.getSessionDetail.mockResolvedValue(sessionDetail);

      const result = await controller.getSessionDetail(
        mockUser as any,
        'session-1',
      );

      expect(result).toEqual(sessionDetail);
      expect(mockHistoryService.getSessionDetail).toHaveBeenCalledWith(
        'user-123',
        'session-1',
      );
    });

    it('should propagate NotFoundException from service', async () => {
      mockHistoryService.getSessionDetail.mockRejectedValue(
        new NotFoundException('Interview session not found'),
      );

      await expect(
        controller.getSessionDetail(mockUser as any, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
