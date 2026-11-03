import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { CvAnalysisService } from './cv-analysis.service';
import { CV_ANALYSIS_USE_CASES } from './cv-analysis.module';
import { OutboxService } from '../outbox/outbox.service';
import { CvRepository, TransactionManager } from '../database';
import { HrEventsGateway } from '../realtime/hr-events.gateway';

/**
 * Characterization of CvAnalysisService (job 002 / P9): snapshots the exact
 * HTTP error messages and the side-effect order (ownership check -> outbox in
 * tx -> commit -> websocket) so the use-case split cannot drift.
 * Goes through the facade so it is valid before and after the split.
 */
describe('CvAnalysisService characterization', () => {
  const userId = 'user-1';
  const fileId = 'file-1';
  const txClient = { id: 'tx-client' };

  let service: CvAnalysisService;
  let commit: jest.Mock;
  const mockTx = { execute: jest.fn() };
  const mockOutboxService = { publishEvent: jest.fn() };
  const mockCvRepo = {
    getOwner: jest.fn(),
    findAnalysis: jest.fn(),
    findJdMatchResult: jest.fn(),
    findCampaignJdContext: jest.fn(),
  };
  const mockHrEventsGateway = { emitCvAnalysisProgress: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CvAnalysisService,
        ...CV_ANALYSIS_USE_CASES,
        { provide: TransactionManager, useValue: mockTx },
        { provide: CvRepository, useValue: mockCvRepo },
        { provide: OutboxService, useValue: mockOutboxService },
        { provide: HrEventsGateway, useValue: mockHrEventsGateway },
      ],
    }).compile();

    service = module.get(CvAnalysisService);
    jest.clearAllMocks();
    commit = jest.fn();
    mockTx.execute.mockImplementation(async (work) => {
      const result = await work(txClient);
      commit();
      return result;
    });
    mockOutboxService.publishEvent.mockResolvedValue('outbox-1');
    mockCvRepo.getOwner.mockResolvedValue(userId);
  });

  describe('ownership (shared by every method)', () => {
    it('404s with the exact message when the CV does not exist', async () => {
      mockCvRepo.getOwner.mockResolvedValue(null);

      await expect(service.getAnalysis(userId, fileId)).rejects.toThrow(
        new NotFoundException('CV document not found.'),
      );
      expect(mockCvRepo.findAnalysis).not.toHaveBeenCalled();
    });

    it('403s with the exact message when another user owns the CV', async () => {
      mockCvRepo.getOwner.mockResolvedValue('someone-else');

      await expect(service.triggerAnalysis(userId, fileId)).rejects.toThrow(
        new ForbiddenException(
          'You do not have permission to access this CV document.',
        ),
      );
      expect(mockTx.execute).not.toHaveBeenCalled();
      expect(mockHrEventsGateway.emitCvAnalysisProgress).not.toHaveBeenCalled();
    });

    it('checks ownership for every public method', async () => {
      mockCvRepo.getOwner.mockResolvedValue(null);

      await expect(
        service.matchByJdText(userId, fileId, 'jd'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.getJdMatchResult(userId, fileId),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.getCampaignJdContext(userId, fileId),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.matchAgainstCampaignJd(userId, fileId),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockCvRepo.getOwner).toHaveBeenCalledTimes(4);
    });
  });

  describe('getAnalysis', () => {
    it('returns the requested language without fallback', async () => {
      mockCvRepo.findAnalysis.mockResolvedValueOnce({
        analysis_data: { skills: ['ts'] },
        language: 'en',
      });

      await expect(service.getAnalysis(userId, fileId)).resolves.toEqual({
        data: { skills: ['ts'] },
        actualLanguage: 'en',
        isFallback: false,
      });
      expect(mockCvRepo.findAnalysis).toHaveBeenCalledTimes(1);
      expect(mockCvRepo.findAnalysis).toHaveBeenCalledWith(
        fileId,
        userId,
        'en',
      );
    });

    it('falls back to the other language and flags it', async () => {
      mockCvRepo.findAnalysis
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ analysis_data: { skills: ['vi'] } });

      await expect(service.getAnalysis(userId, fileId, 'vi')).resolves.toEqual({
        data: { skills: ['vi'] },
        actualLanguage: 'en',
        isFallback: true,
      });
      expect(mockCvRepo.findAnalysis.mock.calls).toEqual([
        [fileId, userId, 'vi'],
        [fileId, userId, 'en'],
      ]);
    });

    it('404s with the exact message when no language is stored', async () => {
      mockCvRepo.findAnalysis.mockResolvedValue(null);

      await expect(service.getAnalysis(userId, fileId)).rejects.toThrow(
        new NotFoundException(
          'Analysis has not been performed for this CV document.',
        ),
      );
    });
  });

  describe('triggerAnalysis', () => {
    it('writes the outbox row inside the tx, then emits progress after commit', async () => {
      await expect(
        service.triggerAnalysis(userId, fileId),
      ).resolves.toBeUndefined();

      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(txClient, {
        aggregateType: 'cv_analysis',
        aggregateId: fileId,
        eventType: 'cv.analyze.requested',
        topic: 'cv.analyze.requested',
        payload: { userId, fileId, jdId: null },
      });
      expect(mockHrEventsGateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
        fileId,
        userId,
        status: 'processing',
        progress: 10,
        message: 'Starting CV analysis...',
      });
      const publishOrder =
        mockOutboxService.publishEvent.mock.invocationCallOrder[0];
      const commitOrder = commit.mock.invocationCallOrder[0];
      const emitOrder =
        mockHrEventsGateway.emitCvAnalysisProgress.mock.invocationCallOrder[0];
      expect(mockCvRepo.getOwner.mock.invocationCallOrder[0]).toBeLessThan(
        mockTx.execute.mock.invocationCallOrder[0],
      );
      expect(publishOrder).toBeLessThan(commitOrder);
      expect(commitOrder).toBeLessThan(emitOrder);
    });

    it('forwards jdId into the outbox payload', async () => {
      await service.triggerAnalysis(userId, fileId, 'jd-9');

      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({ payload: { userId, fileId, jdId: 'jd-9' } }),
      );
    });

    it('emits a failed progress event and rethrows when the tx fails', async () => {
      const boom = new Error('boom');
      mockTx.execute.mockRejectedValue(boom);

      await expect(service.triggerAnalysis(userId, fileId)).rejects.toBe(boom);
      expect(mockHrEventsGateway.emitCvAnalysisProgress).toHaveBeenCalledTimes(
        1,
      );
      expect(mockHrEventsGateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
        fileId,
        userId,
        status: 'failed',
        progress: 0,
        message: 'Failed to start analysis: boom',
      });
    });

    it('swallows websocket emit failures', async () => {
      mockHrEventsGateway.emitCvAnalysisProgress.mockImplementation(() => {
        throw new Error('socket down');
      });

      await expect(
        service.triggerAnalysis(userId, fileId),
      ).resolves.toBeUndefined();
    });
  });

  describe('matchByJdText', () => {
    const jdText = 'Senior TypeScript engineer';

    it('publishes by_jd_text, emits progress after commit and returns the summary', async () => {
      await expect(
        service.matchByJdText(userId, fileId, jdText, 'vi'),
      ).resolves.toEqual({
        message: 'JD match analysis triggered.',
        mode: 'by_jd_text',
        jdTextLength: jdText.length,
      });

      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(txClient, {
        aggregateType: 'cv_analysis',
        aggregateId: fileId,
        eventType: 'cv.jd_match.requested',
        topic: 'cv.jd_match.requested',
        payload: { userId, fileId, mode: 'by_jd_text', jdText, language: 'vi' },
      });
      expect(mockHrEventsGateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
        fileId,
        userId,
        status: 'processing',
        progress: 15,
        message: `Starting JD match analysis (${jdText.length} chars)...`,
      });
      expect(
        mockOutboxService.publishEvent.mock.invocationCallOrder[0],
      ).toBeLessThan(commit.mock.invocationCallOrder[0]);
      expect(commit.mock.invocationCallOrder[0]).toBeLessThan(
        mockHrEventsGateway.emitCvAnalysisProgress.mock.invocationCallOrder[0],
      );
    });

    it('defaults language to en', async () => {
      await service.matchByJdText(userId, fileId, jdText);

      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({
          payload: expect.objectContaining({ language: 'en' }),
        }),
      );
    });

    it('emits a failed progress event and rethrows when the tx fails', async () => {
      const boom = new Error('boom');
      mockTx.execute.mockRejectedValue(boom);

      await expect(service.matchByJdText(userId, fileId, jdText)).rejects.toBe(
        boom,
      );
      expect(mockHrEventsGateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
        fileId,
        userId,
        status: 'failed',
        progress: 0,
        message: 'Failed to start JD match: boom',
      });
    });
  });

  describe('getCampaignJdContext', () => {
    it('returns the empty context when the CV is not linked to a campaign', async () => {
      mockCvRepo.findCampaignJdContext.mockResolvedValue(null);

      await expect(
        service.getCampaignJdContext(userId, fileId),
      ).resolves.toEqual({
        campaign_id: null,
        campaign_title: null,
        jd_id: null,
        jd_text: null,
        has_jd: false,
      });
      expect(mockCvRepo.findCampaignJdContext).toHaveBeenCalledWith(fileId);
    });

    it('trims jd text and flags has_jd', async () => {
      mockCvRepo.findCampaignJdContext.mockResolvedValue({
        campaign_id: 'c-1',
        campaign_title: 'Backend',
        jd_id: 'jd-1',
        jd_text: '  Go developer  ',
      });

      await expect(
        service.getCampaignJdContext(userId, fileId),
      ).resolves.toEqual({
        campaign_id: 'c-1',
        campaign_title: 'Backend',
        jd_id: 'jd-1',
        jd_text: 'Go developer',
        has_jd: true,
      });
    });

    it('treats blank / missing jd text as no JD and nulls undefined fields', async () => {
      mockCvRepo.findCampaignJdContext.mockResolvedValue({
        campaign_id: 'c-1',
        campaign_title: undefined,
        jd_id: null,
        jd_text: '   ',
      });

      await expect(
        service.getCampaignJdContext(userId, fileId),
      ).resolves.toEqual({
        campaign_id: 'c-1',
        campaign_title: null,
        jd_id: null,
        jd_text: null,
        has_jd: false,
      });
    });
  });

  describe('matchAgainstCampaignJd', () => {
    it('404s with the exact message when no JD is linked', async () => {
      mockCvRepo.findCampaignJdContext.mockResolvedValue({
        campaign_id: 'c-1',
        campaign_title: 'Backend',
        jd_id: null,
        jd_text: null,
      });

      await expect(
        service.matchAgainstCampaignJd(userId, fileId),
      ).rejects.toThrow(
        new NotFoundException(
          'No job description is linked to this CV via a campaign.',
        ),
      );
      expect(mockTx.execute).not.toHaveBeenCalled();
    });

    it('matches with the trimmed campaign JD text and requested language', async () => {
      mockCvRepo.findCampaignJdContext.mockResolvedValue({
        campaign_id: 'c-1',
        campaign_title: 'Backend',
        jd_id: 'jd-1',
        jd_text: ' Go developer ',
      });

      await expect(
        service.matchAgainstCampaignJd(userId, fileId, 'vi'),
      ).resolves.toEqual({
        message: 'JD match analysis triggered.',
        mode: 'by_jd_text',
        jdTextLength: 'Go developer'.length,
      });
      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        txClient,
        expect.objectContaining({
          payload: {
            userId,
            fileId,
            mode: 'by_jd_text',
            jdText: 'Go developer',
            language: 'vi',
          },
        }),
      );
    });
  });
});
