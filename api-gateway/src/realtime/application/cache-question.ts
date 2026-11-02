import type { SessionLookupPort } from './ports';

export type CacheQuestionEntry = {
  questionText: string;
  questionId: string;
  turnId: string;
  topic?: string;
  voiceId: string;
};

export type CacheQuestionResult = 'created' | 'pending_same' | 'delivered';

export class CacheQuestion {
  constructor(
    private readonly pending: {
      cache(
        sessionId: string,
        entry: CacheQuestionEntry,
      ): Promise<CacheQuestionResult>;
    },
    private readonly sessions: SessionLookupPort,
    private readonly flushCoalescedTranscript: (
      sessionId: string,
      userId: string,
    ) => void,
  ) {}

  async execute(
    sessionId: string,
    entry: CacheQuestionEntry,
  ): Promise<CacheQuestionResult> {
    const result = await this.pending.cache(sessionId, entry);
    if (result === 'created') {
      const session = await this.sessions
        .getSession(sessionId)
        .catch(() => null);
      if (session?.user_id)
        this.flushCoalescedTranscript(sessionId, session.user_id);
    }
    return result;
  }
}
