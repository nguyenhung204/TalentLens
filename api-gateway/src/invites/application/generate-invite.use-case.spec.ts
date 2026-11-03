import {
  BadRequestException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { GenerateInviteUseCase } from './generate-invite.use-case';

function build(invites: Record<string, jest.Mock>) {
  return new GenerateInviteUseCase(invites as any);
}

const DTO = { campaign_id: 'campaign-1', candidate_id: 'candidate-1' };

describe('GenerateInviteUseCase', () => {
  it('rejects an expired campaign before reading questions or inserting an invite', async () => {
    const invites = {
      findCampaignForMember: jest.fn().mockResolvedValue({
        status: 'published',
        expires_at: new Date(Date.now() - 1_000),
      }),
      findPendingForMember: jest.fn(),
      listCampaignQuestions: jest.fn(),
      createIfPublishedForMember: jest.fn(),
      setCandidateStatus: jest.fn(),
    };
    const useCase = build(invites);

    await expect(useCase.execute('user-1', DTO)).rejects.toBeInstanceOf(
      GoneException,
    );
    expect(invites.findCampaignForMember).toHaveBeenCalledTimes(1);
    expect(invites.findPendingForMember).not.toHaveBeenCalled();
    expect(invites.listCampaignQuestions).not.toHaveBeenCalled();
    expect(invites.createIfPublishedForMember).not.toHaveBeenCalled();
  });

  it('inserts through the atomic repository guard and marks the candidate pending', async () => {
    const invites = {
      findCampaignForMember: jest.fn().mockResolvedValue({
        status: 'published',
        expires_at: new Date(Date.now() + 60_000),
      }),
      findPendingForMember: jest.fn().mockResolvedValue(null),
      listCampaignQuestions: jest.fn().mockResolvedValue([
        {
          question_text: 'Question?',
          expected_answer: 'Answer',
          language: 'en',
          source: 'hr',
          sort_order: 0,
          question_bank_item_id: null,
        },
      ]),
      createIfPublishedForMember: jest.fn().mockResolvedValue({
        token: 'token',
        expires_at: new Date(Date.now() + 60_000),
      }),
      setCandidateStatus: jest.fn(),
    };
    const useCase = build(invites);

    const result = await useCase.execute('user-1', DTO);

    expect(result.invite_url).toBe('/i/token');
    expect(invites.createIfPublishedForMember).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: 'campaign-1',
        candidateId: 'candidate-1',
        userId: 'user-1',
        questionsSnapshotJson: expect.stringContaining('Question?'),
      }),
    );
    expect(invites.setCandidateStatus).toHaveBeenCalledWith(
      'campaign-1',
      'candidate-1',
      'PENDING',
    );
  });

  it('answers 404 "Campaign not found or access denied" for a non-member', async () => {
    const invites = {
      findCampaignForMember: jest.fn().mockResolvedValue(null),
      findPendingForMember: jest.fn(),
    };
    await expect(build(invites).execute('user-1', DTO)).rejects.toThrow(
      new NotFoundException('Campaign not found or access denied'),
    );
    expect(invites.findPendingForMember).not.toHaveBeenCalled();
  });

  it('answers 400 when the campaign is not published', async () => {
    const invites = {
      findCampaignForMember: jest
        .fn()
        .mockResolvedValue({ status: 'draft', expires_at: null }),
      findPendingForMember: jest.fn(),
    };
    await expect(build(invites).execute('user-1', DTO)).rejects.toThrow(
      new BadRequestException(
        'Campaign must be published before generating invites',
      ),
    );
  });

  it('returns the existing pending invite without inserting or touching the candidate status', async () => {
    const invites = {
      findCampaignForMember: jest
        .fn()
        .mockResolvedValue({ status: 'published', expires_at: null }),
      findPendingForMember: jest
        .fn()
        .mockResolvedValue({ id: 'inv-1', token: 'existing' }),
      listCampaignQuestions: jest.fn(),
      createIfPublishedForMember: jest.fn(),
      setCandidateStatus: jest.fn(),
    };
    const result = await build(invites).execute('user-1', DTO);
    expect(result).toEqual({
      id: 'inv-1',
      token: 'existing',
      invite_url: '/i/existing',
    });
    expect(invites.listCampaignQuestions).not.toHaveBeenCalled();
    expect(invites.createIfPublishedForMember).not.toHaveBeenCalled();
    expect(invites.setCandidateStatus).not.toHaveBeenCalled();
  });

  it('answers 400 when the campaign has no questions, before inserting', async () => {
    const invites = {
      findCampaignForMember: jest
        .fn()
        .mockResolvedValue({ status: 'published', expires_at: null }),
      findPendingForMember: jest.fn().mockResolvedValue(null),
      listCampaignQuestions: jest.fn().mockResolvedValue([]),
      createIfPublishedForMember: jest.fn(),
    };
    await expect(build(invites).execute('user-1', DTO)).rejects.toThrow(
      new BadRequestException(
        'Campaign needs at least one interview question before generating invites',
      ),
    );
    expect(invites.createIfPublishedForMember).not.toHaveBeenCalled();
  });

  it('answers 404 when the atomic insert guard finds no published campaign candidate', async () => {
    const invites = {
      findCampaignForMember: jest
        .fn()
        .mockResolvedValue({ status: 'published', expires_at: null }),
      findPendingForMember: jest.fn().mockResolvedValue(null),
      listCampaignQuestions: jest.fn().mockResolvedValue([
        {
          question_text: 'Q',
          expected_answer: null,
          language: 'en',
          source: 'hr',
          sort_order: null,
          question_bank_item_id: null,
        },
      ]),
      createIfPublishedForMember: jest.fn().mockResolvedValue(null),
      setCandidateStatus: jest.fn(),
    };
    await expect(build(invites).execute('user-1', DTO)).rejects.toThrow(
      new NotFoundException(
        'Published campaign candidate not found or access denied',
      ),
    );
    expect(invites.setCandidateStatus).not.toHaveBeenCalled();
  });

  it('caps the invite expiry at the campaign expiry and snapshots questions with defaults', async () => {
    const campaignExpiry = new Date(Date.now() + 60_000);
    const invites = {
      findCampaignForMember: jest
        .fn()
        .mockResolvedValue({ status: 'published', expires_at: campaignExpiry }),
      findPendingForMember: jest.fn().mockResolvedValue(null),
      listCampaignQuestions: jest.fn().mockResolvedValue([
        {
          question_text: 'Q',
          expected_answer: null,
          language: 'vi',
          source: 'bank',
          sort_order: null,
          question_bank_item_id: 'qb-1',
        },
      ]),
      createIfPublishedForMember: jest
        .fn()
        .mockResolvedValue({ token: 't', expires_at: campaignExpiry }),
      setCandidateStatus: jest.fn(),
    };
    await build(invites).execute('user-1', {
      ...DTO,
      expires_at: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    });
    const input = invites.createIfPublishedForMember.mock.calls[0][0];
    expect(input.expiresAt).toBe(campaignExpiry.toISOString());
    expect(input.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.parse(input.questionsSnapshotJson)).toEqual([
      {
        question_text: 'Q',
        expected_answer: '',
        language: 'vi',
        source: 'bank',
        sort_order: 0,
        question_bank_item_id: 'qb-1',
      },
    ]);
  });
});
