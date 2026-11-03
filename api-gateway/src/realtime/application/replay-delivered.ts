import type { PendingQuestion } from '../pending-question.store';

export class ReplayDelivered {
  constructor(
    private readonly pending: {
      getDelivered(
        sessionId: string,
        turnId: string,
      ): Promise<PendingQuestion | null | undefined>;
    },
    private readonly isSuspended: (sessionId: string) => boolean,
    private readonly replayPending: (
      userId: string,
      sessionId: string,
      pending: PendingQuestion,
    ) => void,
  ) {}

  async execute(
    userId: string,
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    if (this.isSuspended(sessionId)) return;
    const delivered = await this.pending.getDelivered(sessionId, turnId);
    if (delivered) this.replayPending(userId, sessionId, delivered);
  }
}
