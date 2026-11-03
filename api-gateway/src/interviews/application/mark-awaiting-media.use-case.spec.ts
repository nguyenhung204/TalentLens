import { NotFoundException } from '@nestjs/common';
import { MarkAwaitingMediaUseCase } from './mark-awaiting-media.use-case';

describe('MarkAwaitingMediaUseCase', () => {
  it('verifies ownership before marking the session awaiting_media', async () => {
    const order: string[] = [];
    const sessions = {
      findByIdAndUser: jest.fn(async () => {
        order.push('check');
        return { id: 'sess-1' };
      }),
      markAwaitingMedia: jest.fn(async () => {
        order.push('mark');
      }),
    };
    const useCase = new MarkAwaitingMediaUseCase(sessions as never);
    await useCase.execute('user-1', 'sess-1');
    expect(sessions.findByIdAndUser).toHaveBeenCalledWith('sess-1', 'user-1');
    expect(sessions.markAwaitingMedia).toHaveBeenCalledWith('sess-1');
    expect(order).toEqual(['check', 'mark']);
  });

  it('does not mark when the session is not found for the user', async () => {
    const sessions = {
      findByIdAndUser: jest.fn().mockResolvedValue(null),
      markAwaitingMedia: jest.fn(),
    };
    const useCase = new MarkAwaitingMediaUseCase(sessions as never);
    await expect(useCase.execute('u', 's')).rejects.toThrow(
      new NotFoundException('Interview session not found'),
    );
    expect(sessions.markAwaitingMedia).not.toHaveBeenCalled();
  });
});
