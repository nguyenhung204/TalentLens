import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Headers,
  Res,
  Sse,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
  MessageEvent,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  Observable,
  interval,
  switchMap,
  takeWhile,
  map,
  startWith,
  of,
  concat,
  EMPTY,
} from 'rxjs';
import { CvAnalysisService } from './cv-analysis.service';
import { TriggerAnalysisDto, TriggerJdTextMatchDto } from './dto';
import { CvAnalysisResult } from './interfaces';
import { toHrFacingAnalysis } from './hr-facing';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

/**
 * Errors after which polling can never succeed. "Analysis has not been
 * performed" is also a 404 but means "not ready yet", so only an unknown CV
 * document is terminal among 404s.
 */
function isTerminalAnalysisError(error: unknown): boolean {
  if (error instanceof ForbiddenException) return true;
  return (
    error instanceof NotFoundException &&
    /CV document not found/i.test(error.message)
  );
}

@Controller('cv')
export class CvAnalysisController {
  constructor(private readonly cvAnalysisService: CvAnalysisService) {}

  /**
   * Get stored analysis result for a CV document.
   * Supports language selection via ?lang= query param or Accept-Language header.
   * Sets X-Analysis-Language response header when a fallback language is returned.
   */
  @Get(':fileId/analysis')
  @HttpCode(HttpStatus.OK)
  async getAnalysis(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
    @Query('lang') lang: string | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
    @Res({ passthrough: true }) res: any,
  ): Promise<CvAnalysisResult> {
    const language = this.resolveLanguage(lang, acceptLanguage);
    const { data, actualLanguage, isFallback } =
      await this.cvAnalysisService.getAnalysis(user.sub, fileId, language);

    if (isFallback) {
      res.setHeader('X-Analysis-Language', actualLanguage);
    }

    return toHrFacingAnalysis(data);
  }

  /**
   * Trigger on-demand CV analysis.
   * Optionally includes a JD identifier for job match analysis.
   * Returns 202 Accepted as analysis runs asynchronously.
   */
  @Post(':fileId/analyze')
  @HttpCode(HttpStatus.ACCEPTED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async triggerAnalysis(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
    @Body() dto: TriggerAnalysisDto,
  ): Promise<{ message: string }> {
    await this.cvAnalysisService.triggerAnalysis(user.sub, fileId, dto.jdId);
    return { message: 'Analysis triggered successfully.' };
  }

  /**
   * SSE endpoint for streaming CV analysis progress section-by-section.
   * Polls for analysis result every 2s, then streams sections progressively.
   * Events: 'progress' (status), 'section' (partial data), 'complete' (full result), 'error'.
   */
  @Get(':fileId/analysis/stream')
  @Sse()
  streamAnalysis(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
    @Query('lang') lang: string | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Observable<MessageEvent> {
    const language = this.resolveLanguage(lang, acceptLanguage);
    const userId = user.sub;

    // Section keys for progressive delivery (HR-facing only)
    const sectionOrder = [
      'hr_briefing',
      'skills_analysis',
      'competency_profile',
      'job_match_report',
      'missing_skills_analysis',
    ];

    let attempts = 0;
    const maxAttempts = 60; // 2s * 60 = 120s max wait

    return new Observable<MessageEvent>((subscriber) => {
      // Self-scheduling loop: the next poll is armed only after the previous
      // one settled, so a slow DB never stacks overlapping polls.
      let closed = false;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let sectionTimer: ReturnType<typeof setInterval> | null = null;

      const finish = (event?: MessageEvent) => {
        if (closed) return;
        if (event) subscriber.next(event);
        closed = true;
        subscriber.complete();
      };

      const streamSections = (data: unknown) => {
        // Emit progress: analysis ready
        subscriber.next({
          data: JSON.stringify({
            status: 'analyzing',
            progress: 100,
            message: 'Analysis complete, streaming results...',
          }),
          type: 'progress',
        });

        // Stream each section with a small delay for visual effect
        let sectionIndex = 0;
        sectionTimer = setInterval(() => {
          if (closed) return;
          if (sectionIndex >= sectionOrder.length) {
            if (sectionTimer) clearInterval(sectionTimer);
            sectionTimer = null;
            // Emit complete event with full data
            finish({ data: JSON.stringify(data), type: 'complete' });
            return;
          }

          const key = sectionOrder[sectionIndex];
          const sectionData = (data as Record<string, unknown>)[key];

          if (sectionData !== null && sectionData !== undefined) {
            subscriber.next({
              data: JSON.stringify({ section: key, data: sectionData }),
              type: 'section',
            });
          }

          sectionIndex++;
        }, 150); // 150ms between sections for smooth streaming effect
      };

      const poll = async () => {
        pollTimer = null;
        if (closed) return;
        attempts++;

        try {
          const { data: raw } = await this.cvAnalysisService.getAnalysis(
            userId,
            fileId,
            language,
          );
          if (closed) return;
          streamSections(toHrFacingAnalysis(raw));
          return;
        } catch (error) {
          if (closed) return;
          if (isTerminalAnalysisError(error)) {
            // Forbidden / unknown CV will never become ready: stop polling.
            finish({
              data: JSON.stringify({
                error:
                  error instanceof Error ? error.message : 'Analysis failed.',
              }),
              type: 'error',
            });
            return;
          }
          if (attempts >= maxAttempts) {
            finish({
              data: JSON.stringify({
                error: 'Analysis timed out. Please try again.',
              }),
              type: 'error',
            });
            return;
          }

          // Analysis not ready yet — send progress update
          const progressPct = Math.min(Math.round((attempts / 15) * 80), 80);
          const messages = [
            'Extracting CV content...',
            'Parsing sections...',
            'Analyzing skills evidence...',
            'Building hiring risks & probes...',
            'Scoring role fit...',
            'Finalizing recruiter briefing...',
          ];
          const msgIndex = Math.min(
            Math.floor(attempts / 3),
            messages.length - 1,
          );

          subscriber.next({
            data: JSON.stringify({
              status: 'analyzing',
              progress: progressPct,
              message: messages[msgIndex],
            }),
            type: 'progress',
          });
        }
        if (!closed) pollTimer = setTimeout(() => void poll(), 2000);
      };

      // Emit initial progress
      subscriber.next({
        data: JSON.stringify({
          status: 'started',
          progress: 0,
          message: 'Starting analysis...',
        }),
        type: 'progress',
      });
      pollTimer = setTimeout(() => void poll(), 2000);

      // Cleanup on unsubscribe (client disconnect) or completion
      return () => {
        closed = true;
        if (pollTimer) clearTimeout(pollTimer);
        if (sectionTimer) clearInterval(sectionTimer);
        pollTimer = null;
        sectionTimer = null;
      };
    });
  }

  /**
   * Resolve language preference from query param or Accept-Language header.
   * Priority: ?lang= query param > Accept-Language header > default "en".
   */
  private resolveLanguage(
    langParam: string | undefined,
    acceptLanguage: string | undefined,
  ): string {
    // Query param takes priority
    if (langParam === 'vi') return 'vi';
    if (langParam === 'en') return 'en';

    // Fall back to Accept-Language header
    if (acceptLanguage && acceptLanguage.includes('vi')) {
      return 'vi';
    }

    // Default to English
    return 'en';
  }

  /**
   * Analyze CV fitness against actual JD text (paste).
   * Match-by-title / position mode has been removed.
   */
  @Post(':fileId/match/by-jd')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async matchByJdText(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
    @Body() dto: TriggerJdTextMatchDto,
    @Query('lang') lang: string | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<Record<string, unknown>> {
    const language = this.resolveLanguage(lang, acceptLanguage);
    return this.cvAnalysisService.matchByJdText(
      user.sub,
      fileId,
      dto.jdText,
      language,
    );
  }

  /**
   * Match CV against the JD already stored on the linked campaign.
   */
  @Post(':fileId/match/campaign')
  @HttpCode(HttpStatus.OK)
  async matchAgainstCampaign(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
    @Query('lang') lang: string | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<Record<string, unknown>> {
    const language = this.resolveLanguage(lang, acceptLanguage);
    return this.cvAnalysisService.matchAgainstCampaignJd(
      user.sub,
      fileId,
      language,
    );
  }

  /**
   * Campaign + JD context for a CV (so the UI never asks HR to re-paste JD).
   */
  @Get(':fileId/campaign-context')
  @HttpCode(HttpStatus.OK)
  async getCampaignContext(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
  ): Promise<Record<string, unknown>> {
    return this.cvAnalysisService.getCampaignJdContext(user.sub, fileId);
  }

  /**
   * Get the latest JD match result for a CV document.
   */
  @Get(':fileId/match')
  @HttpCode(HttpStatus.OK)
  async getJdMatchResult(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
  ): Promise<Record<string, unknown>> {
    const result = await this.cvAnalysisService.getJdMatchResult(
      user.sub,
      fileId,
    );
    if (!result) {
      return { message: 'No JD match result available yet.' };
    }
    return result;
  }
}
