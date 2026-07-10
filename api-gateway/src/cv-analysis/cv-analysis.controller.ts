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
} from '@nestjs/common';
import { Observable, interval, switchMap, takeWhile, map, startWith, of, concat, EMPTY } from 'rxjs';
import { CvAnalysisService } from './cv-analysis.service';
import { TriggerAnalysisDto, TriggerTitleMatchDto, TriggerJdTextMatchDto } from './dto';
import { CvAnalysisResult } from './interfaces';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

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

    return data;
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

    // Section keys for progressive delivery
    const sectionOrder = [
      'ats_compatibility',
      'layout_evaluation',
      'cv_completeness',
      'weakness_report',
      'improvement_suggestions',
      'skills_analysis',
      'quantifiable_achievement',
      'competency_profile',
      'job_match_report',
      'missing_skills_analysis',
    ];

    let attempts = 0;
    const maxAttempts = 60; // 2s * 60 = 120s max wait

    return new Observable<MessageEvent>((subscriber) => {
      const poll = setInterval(async () => {
        attempts++;

        try {
          const { data } = await this.cvAnalysisService.getAnalysis(userId, fileId, language);

          // Analysis is ready — stream sections progressively
          clearInterval(poll);

          // Emit progress: analysis ready
          subscriber.next({
            data: JSON.stringify({ status: 'analyzing', progress: 100, message: 'Analysis complete, streaming results...' }),
            type: 'progress',
          });

          // Stream each section with a small delay for visual effect
          let sectionIndex = 0;
          const streamSections = setInterval(() => {
            if (sectionIndex >= sectionOrder.length) {
              clearInterval(streamSections);
              // Emit complete event with full data
              subscriber.next({
                data: JSON.stringify(data),
                type: 'complete',
              });
              subscriber.complete();
              return;
            }

            const key = sectionOrder[sectionIndex];
            const sectionData = (data as unknown as Record<string, unknown>)[key];

            if (sectionData !== null && sectionData !== undefined) {
              subscriber.next({
                data: JSON.stringify({ section: key, data: sectionData }),
                type: 'section',
              });
            }

            sectionIndex++;
          }, 150); // 150ms between sections for smooth streaming effect

        } catch (error) {
          if (attempts >= maxAttempts) {
            clearInterval(poll);
            subscriber.next({
              data: JSON.stringify({ error: 'Analysis timed out. Please try again.' }),
              type: 'error',
            });
            subscriber.complete();
            return;
          }

          // Analysis not ready yet — send progress update
          const progressPct = Math.min(Math.round((attempts / 15) * 80), 80);
          const messages = [
            'Extracting CV content...',
            'Parsing sections...',
            'Analyzing skills...',
            'Evaluating ATS compatibility...',
            'Generating improvement suggestions...',
            'Finalizing analysis...',
          ];
          const msgIndex = Math.min(Math.floor(attempts / 3), messages.length - 1);

          subscriber.next({
            data: JSON.stringify({ status: 'analyzing', progress: progressPct, message: messages[msgIndex] }),
            type: 'progress',
          });
        }
      }, 2000);

      // Emit initial progress
      subscriber.next({
        data: JSON.stringify({ status: 'started', progress: 0, message: 'Starting analysis...' }),
        type: 'progress',
      });

      // Cleanup on unsubscribe
      return () => {
        clearInterval(poll);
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
   * Mode 1: Analyze CV fitness for a target Job Title + Level.
   * Uses RAG knowledge base to determine expected skills and grade the CV.
   */
  @Post(':fileId/match/by-title')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async matchByTitle(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
    @Body() dto: TriggerTitleMatchDto,
    @Query('lang') lang: string | undefined,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<Record<string, unknown>> {
    const language = this.resolveLanguage(lang, acceptLanguage);
    return this.cvAnalysisService.matchByTitle(
      user.sub,
      fileId,
      dto.targetRole,
      dto.yearsExperience,
      language,
    );
  }

  /**
   * Mode 2: Analyze CV fitness against actual JD text (paste or upload).
   * Parses JD, extracts requirements, scores CV with ATS + level matching.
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
   * Get the latest JD match result for a CV document.
   */
  @Get(':fileId/match')
  @HttpCode(HttpStatus.OK)
  async getJdMatchResult(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
  ): Promise<Record<string, unknown>> {
    const result = await this.cvAnalysisService.getJdMatchResult(user.sub, fileId);
    if (!result) {
      return { message: 'No JD match result available yet.' };
    }
    return result;
  }
}
