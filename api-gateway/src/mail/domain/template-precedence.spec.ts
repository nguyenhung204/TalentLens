import {
  bulkSendTemplates,
  previewTemplates,
  singleSendTemplates,
} from './template-precedence';

describe('template-precedence', () => {
  it('single send: snapshot wins (even empty), request is trimmed as fallback', () => {
    expect(
      singleSendTemplates({
        snapshot: { subject: '', body: 'Snap' },
        requestedSubject: ' Req ',
        requestedBody: ' Body ',
        campaignDesignHtml: undefined,
      }),
    ).toEqual({ subjectTemplate: '', bodyTemplate: 'Snap', designHtml: null });
    expect(
      singleSendTemplates({
        snapshot: undefined,
        requestedSubject: ' Req ',
        requestedBody: ' Body ',
        campaignDesignHtml: '<d/>',
      }),
    ).toEqual({
      subjectTemplate: 'Req',
      bodyTemplate: 'Body',
      designHtml: '<d/>',
    });
  });

  it('bulk send: request > snapshot > default; blank request falls through', () => {
    expect(
      bulkSendTemplates({
        requestedSubject: '  ',
        requestedBody: 'Req body',
        snapshot: { subject: 'Snap subject', body: 'Snap body' },
        defaultSubject: 'Def subject',
        defaultBody: 'Def body',
        clientDesignHtml: null,
        campaignDesignHtml: '<camp/>',
      }),
    ).toEqual({
      subjectTemplate: 'Snap subject',
      bodyTemplate: 'Req body',
      designHtml: '<camp/>',
    });
    expect(
      bulkSendTemplates({
        requestedSubject: undefined,
        requestedBody: undefined,
        snapshot: undefined,
        defaultSubject: 'Def subject',
        defaultBody: 'Def body',
        clientDesignHtml: '<client/>',
        campaignDesignHtml: '<camp/>',
      }),
    ).toEqual({
      subjectTemplate: 'Def subject',
      bodyTemplate: 'Def body',
      designHtml: '<client/>',
    });
  });

  it('preview: request > default, only the client design applies', () => {
    expect(
      previewTemplates({
        requestedSubject: undefined,
        requestedBody: ' B ',
        defaultSubject: 'Def',
        defaultBody: 'DefB',
        clientDesignHtml: null,
      }),
    ).toEqual({ subjectTemplate: 'Def', bodyTemplate: 'B', designHtml: null });
  });
});
