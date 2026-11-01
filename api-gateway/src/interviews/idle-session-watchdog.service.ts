import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SessionRepository } from '../database';
import { runDetached } from '../common/async-utils';
import { InterviewProctoringService } from './interview-proctoring.service';

/** Product rule: 3 minutes without any input disconnects the interview. */
export const IDLE_DISCONNECT_SECONDS = 180;
/**
 * The browser pauses at exactly 3 minutes. The server waits this much longer so
 * it only acts for clients that cannot (closed tab, dead network, throttled
 * tab), never racing a live browser.
 */
export const IDLE_SERVER_GRACE_SECONDS = 45;
/** Sent as the interrupt reason; warning-only, so no violation attempt is spent. */
export const IDLE_TIMEOUT_REASON = 'idle_timeout';

const DEFAULT_INTERVAL_MS = 30_000;
const BATCH_SIZE = 50;

/**
 * Backstop for the 3-minute idle rule. Finds `interviewing` sessions with no
 * candidate input and pauses them through the normal interrupt path (socket
 * event, audit trail, TTS suspended). The candidate resumes with "Continue" or
 * by reopening the invite link. Pausing is idempotent, so running alongside
 * the browser-side timer or on several instances is harmless.
 */
@Injectable()
export class IdleSessionWatchdogService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(IdleSessionWatchdogService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly intervalMs: number;

  constructor(
    config: ConfigService,
    private readonly sessions: SessionRepository,
    private readonly proctoring: InterviewProctoringService,
  ) {
    this.intervalMs = Math.max(
      5_000,
      Number(config.get<string>('IDLE_WATCHDOG_INTERVAL_MS')) ||
        DEFAULT_INTERVAL_MS,
    );
  }

  onModuleInit(): void {
    this.timer = setInterval(
      () =>
        runDetached(this.logger, 'Idle session watchdog', () => this.tick()),
      this.intervalMs,
    );
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass; returns the ids it paused. */
  async tick(): Promise<string[]> {
    if (this.running) return [];
    this.running = true;
    const paused: string[] = [];
    try {
      const threshold = IDLE_DISCONNECT_SECONDS + IDLE_SERVER_GRACE_SECONDS;
      const idle = await this.sessions.findIdleInterviewing(
        threshold,
        BATCH_SIZE,
      );
      for (const session of idle) {
        try {
          // The batch can be stale: the candidate may have spoken since the scan.
          if (
            !(await this.sessions.isIdleInterviewing(session.id, threshold))
          ) {
            continue;
          }
          await this.proctoring.interruptSession(session.user_id, session.id, {
            reasons: [IDLE_TIMEOUT_REASON],
            question_index: session.current_question_index,
          });
          paused.push(session.id);
          this.logger.log(`Session ${session.id} paused: no input (idle)`);
        } catch (error) {
          this.logger.warn(
            `Idle pause failed for session ${session.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    } finally {
      this.running = false;
    }
    return paused;
  }
}
