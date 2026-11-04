import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Client as MinioClient } from 'minio';
import type { FinalizeManifestDto } from '../../src/interviews/dto';
import { InterviewLifecycleRepository } from '../../src/database/repositories/interview-lifecycle.repository';
import { InterviewMediaRepository } from '../../src/database/repositories/interview-media.repository';
import { MediaUploadRepository } from '../../src/database/repositories/media-upload.repository';
import { OutboxEventRepository } from '../../src/database/repositories/outbox-event.repository';
import { MediaUploadService } from '../../src/media/media-upload.service';
import type { MediaSessionAccess } from '../../src/media/media-session-access.service';
import { FinalizeManifestUseCase } from '../../src/media/application/finalize-manifest.use-case';
import { VerifyMediaChunkUseCase } from '../../src/media/application/verify-media-chunk.use-case';
import { OutboxService } from '../../src/outbox/outbox.service';
import {
  count,
  createPgContext,
  Fixtures,
  PgContext,
  resetDatabase,
} from './setup';

describe('MediaUploadService.finalizeManifest on real PostgreSQL', () => {
  let ctx: PgContext;
  let fx: Fixtures;
  let service: MediaUploadService;
  let access: { assertWriteAccess: jest.Mock };

  const dto = {
    chunks: [],
    summary: { total: 2 },
  } as unknown as FinalizeManifestDto;

  async function seedSession() {
    const hr = await fx.user('hr@media.test', ['recruiter']);
    const org = await fx.org(hr.id);
    const jd = await fx.jobDescription(hr.id);
    const campaignId = await fx.campaign(org, hr.id, jd);
    const candidateId = await fx.candidate(org, 'cand@media.test');
    await fx.campaignCandidate(campaignId, candidateId);
    const inviteId = await fx.invite(campaignId, candidateId, 'media-token');
    await ctx.db.query(
      `UPDATE invites SET status = 'IN_PROGRESS' WHERE id = $1`,
      [inviteId],
    );
    const candidateUser = await fx.user('cand@media.test');
    const sessionId = await fx.session(candidateUser.id, jd, 'in_progress');
    await ctx.db.query(
      `UPDATE interview_sessions SET campaign_id = $1, candidate_id = $2, invite_id = $3 WHERE id = $4`,
      [campaignId, candidateId, inviteId, sessionId],
    );
    await ctx.db.query(`UPDATE invites SET session_id = $1 WHERE id = $2`, [
      sessionId,
      inviteId,
    ]);
    return {
      sessionId,
      userId: candidateUser.id,
      campaignId,
      candidateId,
      inviteId,
    };
  }

  async function reserve(
    sessionId: string,
    mediaType: string,
    chunkIndex: number,
    status = 'verified',
  ) {
    await ctx.db.query(
      `INSERT INTO media_upload_reservations
         (session_id, media_type, question_index, chunk_index, minio_path, status)
       VALUES ($1, $2, 0, $3, $4, $5)`,
      [
        sessionId,
        mediaType,
        chunkIndex,
        `s/${sessionId}/${mediaType}-${chunkIndex}.webm`,
        status,
      ],
    );
  }

  beforeAll(async () => {
    ctx = await createPgContext();
    fx = new Fixtures(ctx.db);
  });
  afterAll(async () => ctx.close());

  function buildService(outbox: OutboxService) {
    const uploads = new MediaUploadRepository(ctx.db);
    return new MediaUploadService(
      uploads,
      access as unknown as MediaSessionAccess,
      {} as MinioClient,
      new VerifyMediaChunkUseCase(uploads, {} as MinioClient),
      new FinalizeManifestUseCase(
        uploads,
        new InterviewMediaRepository(ctx.db),
        ctx.tx,
        new InterviewLifecycleRepository(ctx.db),
        outbox,
      ),
    );
  }

  beforeEach(async () => {
    await resetDatabase(ctx.db);
    access = { assertWriteAccess: jest.fn().mockResolvedValue({}) };
    service = buildService(
      new OutboxService(new OutboxEventRepository(ctx.db)),
    );
  });

  it('writes manifest, awaiting_media revision, placeholders, rich-media job, completion status and outbox event atomically', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await reserve(s.sessionId, 'video', 1);
    await reserve(s.sessionId, 'audio', 0);

    const result = await service.finalizeManifest(s.userId, s.sessionId, dto);

    expect(result).toEqual({ revision: 1, chunk_count: 3, is_complete: true });
    const session = await ctx.db.query<{ status: string; rev: number }>(
      `SELECT status, media_manifest_revision AS rev FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(session.rows[0]).toEqual({ status: 'awaiting_media', rev: 1 });
    expect(
      await count(
        ctx.db,
        'session_media_manifests',
        'is_complete AND revision = 1',
      ),
    ).toBe(1);
    expect(await count(ctx.db, 'interview_media')).toBe(3);
    const job = await ctx.db.query<{
      manifest_revision: number;
      status: string;
    }>(
      `SELECT manifest_revision, status FROM rich_media_jobs WHERE session_id = $1`,
      [s.sessionId],
    );
    expect(job.rows).toEqual([{ manifest_revision: 1, status: 'pending' }]);
    const inv = await ctx.db.query<{ status: string }>(
      `SELECT status FROM invites WHERE id = $1`,
      [s.inviteId],
    );
    expect(inv.rows[0].status).toBe('COMPLETED');
    const cc = await ctx.db.query<{ status: string }>(
      `SELECT status FROM campaign_candidates WHERE campaign_id = $1 AND candidate_id = $2`,
      [s.campaignId, s.candidateId],
    );
    expect(cc.rows[0].status).toBe('COMPLETED');
    const events = await ctx.db.query<{
      topic: string;
      payload: { revision: number };
    }>(`SELECT topic, payload FROM outbox_events`);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].topic).toBe('session.media_ready');
    expect(events.rows[0].payload.revision).toBe(1);
  });

  it('repeated finalization with the same verified chunks returns revision 1 and writes nothing new', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await reserve(s.sessionId, 'audio', 0);

    const first = await service.finalizeManifest(s.userId, s.sessionId, dto);
    const second = await service.finalizeManifest(s.userId, s.sessionId, dto);
    const third = await service.finalizeManifest(s.userId, s.sessionId, dto);

    expect(first).toEqual({ revision: 1, chunk_count: 2, is_complete: true });
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(1);
    expect(await count(ctx.db, 'interview_media')).toBe(2);
    const job = await ctx.db.query<{
      manifest_revision: number;
      status: string;
    }>(`SELECT manifest_revision, status FROM rich_media_jobs`);
    expect(job.rows).toEqual([{ manifest_revision: 1, status: 'pending' }]);
    expect(await count(ctx.db, 'outbox_events')).toBe(1);
    const session = await ctx.db.query<{ rev: number }>(
      `SELECT media_manifest_revision AS rev FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(session.rows[0].rev).toBe(1);
  });

  type JobRow = {
    manifest_revision: number;
    status: string;
    attempt_count: number;
    last_error: string | null;
    lease_token: string | null;
    lease_expires_at: Date | null;
  };
  const readJob = async (sessionId: string) =>
    (
      await ctx.db.query<JobRow>(
        `SELECT manifest_revision, status, attempt_count, last_error, lease_token, lease_expires_at
           FROM rich_media_jobs WHERE session_id = $1`,
        [sessionId],
      )
    ).rows;
  const setJob = (sessionId: string, status: string, leased: boolean) =>
    ctx.db.query(
      `UPDATE rich_media_jobs SET status = $2, attempt_count = 4,
              last_error = 'boom',
              next_attempt_at = NOW() + INTERVAL '1 hour',
              lease_token = CASE WHEN $3 THEN gen_random_uuid() END,
              lease_expires_at = CASE WHEN $3 THEN NOW() + INTERVAL '1 hour' END
        WHERE session_id = $1`,
      [sessionId, status, leased],
    );

  it('an identical re-finalization resets a failed job to pending (same revision, no new manifest/outbox); a NEW verified chunk makes revision 2 and resets the job', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await service.finalizeManifest(s.userId, s.sessionId, dto);
    await setJob(s.sessionId, 'failed', true);

    const again = await service.finalizeManifest(s.userId, s.sessionId, dto);
    expect(again.revision).toBe(1);
    const reset = await readJob(s.sessionId);
    expect(reset).toHaveLength(1);
    expect(reset[0]).toMatchObject({
      manifest_revision: 1,
      status: 'pending',
      attempt_count: 0,
      last_error: null,
      lease_token: null,
      lease_expires_at: null,
    });
    const due = await ctx.db.query(
      `SELECT 1 FROM rich_media_jobs WHERE session_id = $1 AND next_attempt_at <= NOW()`,
      [s.sessionId],
    );
    expect(due.rowCount).toBe(1);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(1);
    expect(await count(ctx.db, 'outbox_events')).toBe(1);
    const session = await ctx.db.query<{ rev: number }>(
      `SELECT media_manifest_revision AS rev FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(session.rows[0].rev).toBe(1);

    // A chunk verified after the first finalize changes the recording: new
    // revision, and the job is reset so the worker picks the new manifest up.
    await setJob(s.sessionId, 'failed', true);
    await reserve(s.sessionId, 'video', 1);
    const next = await service.finalizeManifest(s.userId, s.sessionId, dto);
    expect(next).toEqual({ revision: 2, chunk_count: 2, is_complete: true });
    expect(await readJob(s.sessionId)).toEqual([
      {
        manifest_revision: 2,
        status: 'pending',
        attempt_count: 0,
        last_error: null,
        lease_token: null,
        lease_expires_at: null,
      },
    ]);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(2);
    expect(await count(ctx.db, 'outbox_events')).toBe(2);
  });

  it.each([
    ['retry_wait', false],
    ['processing', true],
    ['pending', false],
    ['ready', false],
  ])(
    're-finalize with the same chunks does not touch a %s job (leased=%s)',
    async (status, leased) => {
      const s = await seedSession();
      await reserve(s.sessionId, 'video', 0);
      await service.finalizeManifest(s.userId, s.sessionId, dto);
      await setJob(s.sessionId, status, leased);
      const before = await readJob(s.sessionId);

      const again = await service.finalizeManifest(s.userId, s.sessionId, dto);

      expect(again.revision).toBe(1);
      expect(await readJob(s.sessionId)).toEqual(before);
      expect(before[0]).toMatchObject({ status, attempt_count: 4 });
      expect(await count(ctx.db, 'session_media_manifests')).toBe(1);
      expect(await count(ctx.db, 'outbox_events')).toBe(1);
    },
  );

  it('two parallel re-finalizations on a failed job reset it exactly once and both answer the same revision', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await service.finalizeManifest(s.userId, s.sessionId, dto);
    await setJob(s.sessionId, 'failed', true);
    const resets = jest.spyOn(
      MediaUploadRepository.prototype,
      'resetFailedRichMediaJob',
    );

    try {
      const results = await Promise.all([
        service.finalizeManifest(s.userId, s.sessionId, dto),
        service.finalizeManifest(s.userId, s.sessionId, dto),
      ]);

      expect(results[0]).toEqual({
        revision: 1,
        chunk_count: 1,
        is_complete: true,
      });
      expect(results[1]).toEqual(results[0]);
      const outcomes = await Promise.all(
        resets.mock.results.map((r) => r.value as Promise<boolean>),
      );
      expect(outcomes.filter(Boolean)).toHaveLength(1);
    } finally {
      resets.mockRestore();
    }
    expect(await readJob(s.sessionId)).toMatchObject([
      { manifest_revision: 1, status: 'pending', attempt_count: 0 },
    ]);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(1);
    expect(await count(ctx.db, 'outbox_events')).toBe(1);
  });

  it('a late verified chunk after finalize makes revision 2 with chunk_count 2 and a second outbox event', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    const first = await service.finalizeManifest(s.userId, s.sessionId, dto);
    expect(first).toEqual({ revision: 1, chunk_count: 1, is_complete: true });

    await reserve(s.sessionId, 'screen', 0);
    const second = await service.finalizeManifest(s.userId, s.sessionId, dto);

    expect(second).toEqual({ revision: 2, chunk_count: 2, is_complete: true });
    expect(await count(ctx.db, 'session_media_manifests')).toBe(2);
    expect(await count(ctx.db, 'interview_media')).toBe(2);
    const session = await ctx.db.query<{ rev: number }>(
      `SELECT media_manifest_revision AS rev FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(session.rows[0].rev).toBe(2);
    const events = await ctx.db.query<{ revision: number }>(
      `SELECT (payload->>'revision')::int AS revision FROM outbox_events ORDER BY 1`,
    );
    expect(events.rows.map((r) => r.revision)).toEqual([1, 2]);
    const manifest = await ctx.db.query<{
      manifest: { chunks: { reservation_id: string }[] };
    }>(
      `SELECT manifest FROM session_media_manifests WHERE session_id = $1 AND revision = 2`,
      [s.sessionId],
    );
    expect(manifest.rows[0].manifest.chunks).toHaveLength(2);

    // And the new identity is itself idempotent.
    const third = await service.finalizeManifest(s.userId, s.sessionId, dto);
    expect(third).toEqual(second);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(2);
  });

  it('a legacy complete manifest without reservation ids counts as different: re-finalize opens revision 2', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await service.finalizeManifest(s.userId, s.sessionId, dto);
    await ctx.db.query(
      `UPDATE session_media_manifests
          SET manifest = jsonb_build_object(
            'revision', 1,
            'chunks', jsonb_build_array(jsonb_build_object('minio_path', 'legacy'))
          )
        WHERE session_id = $1`,
      [s.sessionId],
    );

    const second = await service.finalizeManifest(s.userId, s.sessionId, dto);

    expect(second.revision).toBe(2);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(2);
    expect(await count(ctx.db, 'outbox_events')).toBe(2);
  });

  it('does not downgrade a session already completed', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await ctx.db.query(
      `UPDATE interview_sessions SET status = 'completed' WHERE id = $1`,
      [s.sessionId],
    );
    await service.finalizeManifest(s.userId, s.sessionId, dto);
    const row = await ctx.db.query<{ status: string }>(
      `SELECT status FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(row.rows[0].status).toBe('completed');
  });

  it('rejects with nothing written when there is no verified capture', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'audio', 0); // audio alone is not capture

    await expect(
      service.finalizeManifest(s.userId, s.sessionId, dto),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(0);
    expect(await count(ctx.db, 'rich_media_jobs')).toBe(0);
    expect(await count(ctx.db, 'outbox_events')).toBe(0);
  });

  it('rejects while capture chunks are still pending', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    await reserve(s.sessionId, 'video', 1, 'pending');
    await expect(
      service.finalizeManifest(s.userId, s.sessionId, dto),
    ).rejects.toThrow(
      'Media uploads are still pending; retry finalization shortly',
    );
    expect(await count(ctx.db, 'session_media_manifests')).toBe(0);
  });

  it('rolls everything back when the outbox write (last step) fails', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);
    const failing = buildService({
      publishEvent: jest.fn().mockRejectedValue(new Error('outbox down')),
    } as unknown as OutboxService);

    await expect(
      failing.finalizeManifest(s.userId, s.sessionId, dto),
    ).rejects.toThrow('outbox down');

    const session = await ctx.db.query<{ status: string; rev: number }>(
      `SELECT status, media_manifest_revision AS rev FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(session.rows[0]).toEqual({ status: 'in_progress', rev: 0 });
    expect(await count(ctx.db, 'session_media_manifests')).toBe(0);
    expect(await count(ctx.db, 'interview_media')).toBe(0);
    expect(await count(ctx.db, 'rich_media_jobs')).toBe(0);
    const inv = await ctx.db.query<{ status: string }>(
      `SELECT status FROM invites WHERE id = $1`,
      [s.inviteId],
    );
    expect(inv.rows[0].status).toBe('IN_PROGRESS');
  });

  it('an unknown session id is NotFound (after the access check)', async () => {
    await expect(
      service.finalizeManifest(
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002',
        dto,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('concurrent finalizations converge on revision 1: one manifest, both responses equal', async () => {
    const s = await seedSession();
    await reserve(s.sessionId, 'video', 0);

    const results = await Promise.all([
      service.finalizeManifest(s.userId, s.sessionId, dto),
      service.finalizeManifest(s.userId, s.sessionId, dto),
    ]);

    expect(results[0]).toEqual({
      revision: 1,
      chunk_count: 1,
      is_complete: true,
    });
    expect(results[1]).toEqual(results[0]);
    expect(await count(ctx.db, 'session_media_manifests')).toBe(1);
    expect(await count(ctx.db, 'rich_media_jobs')).toBe(1);
    expect(await count(ctx.db, 'outbox_events')).toBe(1);
    const session = await ctx.db.query<{ rev: number }>(
      `SELECT media_manifest_revision AS rev FROM interview_sessions WHERE id = $1`,
      [s.sessionId],
    );
    expect(session.rows[0].rev).toBe(1);
  });
});
