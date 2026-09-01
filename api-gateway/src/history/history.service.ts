import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import type {
  InterviewSessionSummary,
  InterviewSessionDetail,
  InterviewQAEntry,
  PaginatedResponse,
} from './interfaces';
import { SessionRepository, InterviewQARepository } from '../database';

@Injectable()
export class HistoryService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly qa: InterviewQARepository,
  ) {}

  async getHistory(
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<PaginatedResponse<InterviewSessionSummary>> {
    const offset = (page - 1) * pageSize;
    const total = await this.sessions.countByUser(userId);
    const rows = await this.sessions.findByUser(userId, pageSize, offset);

    const items = rows as unknown as InterviewSessionSummary[];
    const totalPages = Math.ceil(total / pageSize);

    return { items, total, page, pageSize, totalPages };
  }

  async getSessionDetail(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSessionDetail> {
    // Owner OR HR member of the campaign's organization
    const session = await this.sessions.findDetailWithAccess(sessionId, userId);

    if (!session) {
      const exists = await this.sessions.exists(sessionId);
      if (exists) {
        throw new ForbiddenException('No access to this interview session');
      }
      throw new NotFoundException('Interview session not found');
    }

    const isSessionOwner = session.user_id === userId;
    const qaRows = await this.qa.findBySession(sessionId);

    // Blind Candidate Serialization: strip proctor/anti-cheat namespaces from
    // feedback when the requester is the candidate (session owner). HR org
    // members retain full proctor_signals for the integrity scorecard.
    const questions: InterviewQAEntry[] = qaRows.map((row) => ({
      ...(row as unknown as InterviewQAEntry),
      feedback: isSessionOwner
        ? scrubCandidateFeedback(row.feedback)
        : row.feedback,
    }));

    return {
      ...(session as unknown as InterviewSessionDetail),
      questions,
    };
  }
}

/** Remove HR-only anti-cheat namespaces from QA feedback for candidates. */
export function scrubCandidateFeedback(
  feedback: unknown,
): Record<string, unknown> | null {
  if (feedback == null) return null;
  if (typeof feedback !== 'object' || Array.isArray(feedback)) {
    return null;
  }
  const {
    proctor_signals: _ps,
    integrity: _ig,
    ...publicFeedback
  } = feedback as Record<string, unknown>;
  return publicFeedback;
}
