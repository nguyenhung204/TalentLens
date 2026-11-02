import { NotFoundException } from '@nestjs/common';
import { SessionRepository } from '../../database';
import { InterviewSession } from '../interfaces';

/** Loads a session owned by the user or throws the 404 the API contract expects. */
export async function requireOwnedSession(
  sessions: SessionRepository,
  sessionId: string,
  userId: string,
): Promise<InterviewSession> {
  const row = await sessions.findByIdAndUser(sessionId, userId);
  if (!row) throw new NotFoundException('Interview session not found');
  return row as InterviewSession;
}
