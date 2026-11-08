import {
  CAMPAIGN_LIST_MAX_PAGE_SIZE,
  CampaignsController,
} from './campaigns.controller';

describe('CampaignsController.list paging params', () => {
  const user = { sub: 'u-1' } as never;
  const build = () => {
    const service = { list: jest.fn().mockResolvedValue({ items: [] }) };
    return { controller: new CampaignsController(service as never), service };
  };

  it('defaults to page 1, 10 per page', () => {
    const { controller, service } = build();
    void controller.list(user, 'org-1');
    expect(service.list).toHaveBeenCalledWith('u-1', 'org-1', 1, 10);
  });

  it('lets the frontend fetch a whole list, but caps the page size', () => {
    const { controller, service } = build();
    void controller.list(user, 'org-1', '1', '500');
    expect(service.list).toHaveBeenLastCalledWith('u-1', 'org-1', 1, 500);
    void controller.list(user, 'org-1', '1', '100000');
    expect(service.list).toHaveBeenLastCalledWith(
      'u-1',
      'org-1',
      1,
      CAMPAIGN_LIST_MAX_PAGE_SIZE,
    );
  });

  it('falls back on junk and never goes below 1', () => {
    const { controller, service } = build();
    void controller.list(user, 'org-1', 'abc', '-5');
    expect(service.list).toHaveBeenLastCalledWith('u-1', 'org-1', 1, 1);
    void controller.list(user, 'org-1', '0', 'x');
    expect(service.list).toHaveBeenLastCalledWith('u-1', 'org-1', 1, 10);
  });
});
