import { GoneException } from '@nestjs/common';
import { InvitesService } from './invites.service';

function build(invites: Record<string, jest.Mock>) {
  return new InvitesService(
    invites as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
}

describe('InvitesService.generate', () => {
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
    const service = build(invites);

    await expect(
      service.generate('user-1', {
        campaign_id: 'campaign-1',
        candidate_id: 'candidate-1',
      }),
    ).rejects.toBeInstanceOf(GoneException);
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
    const service = build(invites);

    const result = await service.generate('user-1', {
      campaign_id: 'campaign-1',
      candidate_id: 'candidate-1',
    });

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
});
