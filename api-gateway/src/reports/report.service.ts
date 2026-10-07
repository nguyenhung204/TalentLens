import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client as MinioClient } from 'minio';
import puppeteer, { Browser, Page } from 'puppeteer';
import pLimit from 'p-limit';
import { DatabaseService } from '../database';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from '../files/minio.provider';
import { runWithPdfQueueTimeout } from './pdf-queue';

const BUCKET = 'interview-platform';
const pdfLimit = pLimit(2);
/** Collapse repeated report opens by the same recruiter into one audit row. */
const VIEW_DEDUPE_MINUTES = 30;

export interface AuditEntry {
  actor: string;
  action: string;
  entity_type: string;
  created_at: Date;
  payload: Record<string, unknown>;
}

export interface ReportListItem {
  session_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  campaign_id: string;
  campaign_title: string;
  completed_at: Date | null;
  report_status: 'ready' | 'processing' | 'attention';
  pip_status: string | null;
  pip_error: string | null;
}

@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);
  private browser: Browser | null = null;
  private exportCount = 0;
  private lastUsedAt = 0;
  private readonly maxExportsBeforeRecycle = 50;
  private readonly idleRecycleMs = 60 * 60 * 1000;

  constructor(
    private readonly db: DatabaseService,
    @Inject(MINIO_CLIENT) private readonly minio: MinioClient,
    @Inject(MINIO_PRESIGN_CLIENT) private readonly presign: MinioClient,
    private readonly config: ConfigService,
  ) {}

  /**
   * HR's report queue is deliberately session-based: candidates and jobs own
   * their own workflows, while this endpoint owns report readiness.
   */
  async listReports(userId: string): Promise<ReportListItem[]> {
    const result = await this.db.query<ReportListItem>(
      `SELECT s.id AS session_id,
              candidate.id AS candidate_id,
              candidate.full_name,
              candidate.email,
              campaign.id AS campaign_id,
              campaign.title AS campaign_title,
              s.completed_at,
              pip.status AS pip_status,
              COALESCE(pip.error_message, job.last_error) AS pip_error,
              'ready' AS report_status
       FROM interview_sessions AS s
       JOIN campaigns AS campaign ON campaign.id = s.campaign_id
       JOIN candidates AS candidate ON candidate.id = s.candidate_id
       JOIN organization_members AS membership
         ON membership.org_id = campaign.organization_id
       LEFT JOIN interview_pip_media AS pip ON pip.session_id = s.id
       LEFT JOIN rich_media_jobs AS job ON job.session_id = s.id
       WHERE membership.user_id = $1
         AND s.status = 'completed'
         AND pip.status = 'ready'
       ORDER BY s.completed_at DESC NULLS LAST, s.created_at DESC`,
      [userId],
    );
    return result.rows;
  }

  /**
   * @param accessToken bare JWT (no `Bearer ` prefix) used by the headless
   * browser to authenticate its callbacks into the API.
   */
  async exportSessionPdf(
    userId: string,
    sessionId: string,
    accessToken: string | undefined,
  ): Promise<{ download_url: string; minio_path: string }> {
    await this.assertHrAccess(userId, sessionId, true);

    const queueWaitMs = 120_000;

    return runWithPdfQueueTimeout(
      queueWaitMs,
      async () => {
        const frontendBase =
          this.config.get<string>('PDF_FRONTEND_URL') ||
          this.config.get<string>('FRONTEND_INTERNAL_URL') ||
          'http://frontend:3000';
        const printUrl = `${frontendBase.replace(/\/$/, '')}/internal/pdf-template/${sessionId}`;

        const pdfBuffer = await this.renderPdf(printUrl, accessToken);

        const objectKey = `interview-reports/${sessionId}/report.pdf`;
        await this.minio.putObject(
          BUCKET,
          objectKey,
          pdfBuffer,
          pdfBuffer.length,
          { 'Content-Type': 'application/pdf' },
        );

        const minioPath = `s3://${BUCKET}/${objectKey}`;
        const download_url = await this.presign.presignedGetObject(
          BUCKET,
          objectKey,
          900,
        );

        this.logger.log(`PDF exported session=${sessionId} path=${minioPath}`);
        return { download_url, minio_path: minioPath };
      },
      pdfLimit,
    );
  }

  private async renderPdf(
    printUrl: string,
    accessToken: string | undefined,
  ): Promise<Buffer> {
    const browser = await this.getOrRecycleBrowser();
    const page: Page = await browser.newPage();
    try {
      if (accessToken) {
        // Auth travels only on the HTTP request to the template (and any
        // residual in-page fetches). Never put JWTs in the URL — they leak
        // into access logs, APM, and crash dumps.
        await page.setExtraHTTPHeaders({
          Authorization: `Bearer ${accessToken}`,
        });
      }
      await page.goto(printUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
      await page.waitForSelector('#report-ready-to-print', { timeout: 60_000 });
      const pdf = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '20px', bottom: '20px', left: '20px', right: '20px' },
      });
      this.exportCount += 1;
      this.lastUsedAt = Date.now();
      return Buffer.from(pdf);
    } finally {
      try {
        await page.close();
      } catch {
        /* ignore */
      }
    }
  }

  private async getOrRecycleBrowser(): Promise<Browser> {
    const idle =
      this.lastUsedAt > 0 && Date.now() - this.lastUsedAt > this.idleRecycleMs;
    const overQuota = this.exportCount >= this.maxExportsBeforeRecycle;
    if (this.browser && (idle || overQuota)) {
      this.logger.log(
        `Recycling Puppeteer browser (exports=${this.exportCount}, idle=${idle})`,
      );
      try {
        await this.browser.close();
      } catch {
        /* ignore */
      }
      this.browser = null;
      this.exportCount = 0;
    }
    if (!this.browser || !this.browser.connected) {
      const executablePath =
        process.env.PUPPETEER_EXECUTABLE_PATH ||
        process.env.CHROME_PATH ||
        undefined;
      this.browser = await puppeteer.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      });
      this.lastUsedAt = Date.now();
    }
    return this.browser;
  }

  /**
   * Audit trail for one session's HR report. Reading the report is itself an
   * auditable event, so the access is recorded (deduped per actor per window)
   * before the trail is returned.
   */
  async getSessionAudit(
    userId: string,
    sessionId: string,
  ): Promise<{ entries: AuditEntry[] }> {
    const organizationId = await this.assertHrAccess(userId, sessionId, true);
    await this.recordReportViewed(organizationId, userId, sessionId);

    const result = await this.db.query(
      `SELECT a.action, a.entity_type, a.created_at, a.payload,
              COALESCE(u.email, 'system') AS actor
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.entity_type = 'interview_session' AND a.entity_id = $1
       ORDER BY a.created_at DESC
       LIMIT 50`,
      [sessionId],
    );
    return { entries: result.rows as AuditEntry[] };
  }

  /**
   * One `report_viewed` row per actor per session per dedupe window, so the
   * trail stays readable instead of logging every re-render.
   */
  private async recordReportViewed(
    organizationId: string | null,
    userId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO audit_logs
           (organization_id, actor_user_id, action, entity_type, entity_id, payload)
         SELECT $1, $2, 'report_viewed', 'interview_session', $3, '{}'::jsonb
         WHERE NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE actor_user_id = $2
             AND action = 'report_viewed'
             AND entity_type = 'interview_session'
             AND entity_id = $3
             AND created_at > NOW() - ($4 || ' minutes')::interval
         )`,
        [organizationId, userId, sessionId, String(VIEW_DEDUPE_MINUTES)],
      );
    } catch (error) {
      // Audit logging must never break report rendering.
      this.logger.warn(
        `Failed to record report_viewed session=${sessionId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * HR org members only — candidates (session owners) cannot export PDF.
   * Returns the owning organization id so callers can attribute audit rows.
   */
  private async assertHrAccess(
    userId: string,
    sessionId: string,
    requireReportReady = false,
  ): Promise<string | null> {
    const result = await this.db.query<{
      id: string;
      organization_id: string | null;
      status: string;
      pip_status: string | null;
    }>(
      `SELECT s.id, c.organization_id, s.status,
              pip.status AS pip_status
       FROM interview_sessions s
       JOIN campaigns c ON c.id = s.campaign_id
       JOIN organization_members om ON om.org_id = c.organization_id
       LEFT JOIN interview_pip_media pip ON pip.session_id = s.id
       WHERE s.id = $1 AND om.user_id = $2
       GROUP BY s.id, c.organization_id, s.status, pip.status`,
      [sessionId, userId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new NotFoundException(
        `Session ${sessionId} not found or forbidden`,
      );
    }
    if (
      requireReportReady &&
      (row.status !== 'completed' ||
        row.pip_status !== 'ready')
    ) {
      throw new BadRequestException(
        `Report ${sessionId} is still processing rich media and offline STT`,
      );
    }
    return row.organization_id ?? null;
  }
}
