/**
 * i18n keys the no-LLM UI e2e looks up. Every label is chosen by KEY, never by
 * its English text: several keys share one English string but read differently
 * in Vietnamese ("Clear filters", "Completed", "Remove"), and picking the first
 * match produced the wrong button name.
 */

export const L = {
  details: 'adminConsole.users.detail',
  recruiter: 'adminConsole.users.role.recruiter',
  rolesSaved: 'adminConsole.users.rolesSaved',
  rolesSave: 'adminConsole.users.rolesSave',
  grantConfirm: 'adminConsole.users.role.grantConfirm',
  revokeConfirm: 'adminConsole.users.role.revokeConfirm',
  lockReason: 'adminConsole.users.lockReason',
  lock: 'adminConsole.users.lock',
  unlock: 'adminConsole.users.unlock',
  locked: 'adminConsole.users.locked',
  lockedDeferred: 'adminConsole.users.lockedDeferred',
  loginRevoked: 'adminConsole.login.revoked',
  loginDisabled: 'adminConsole.login.disabled',
  rateSave: 'adminConsole.rateLimits.save',
  campaign: 'hrViews.list.campaign',
  viewList: 'hrViews.list.view.list',
  viewGroup: 'hrViews.list.view.group',
  clearFilters: 'hrViews.list.clearFilters',
  next: 'table.next',
  bulkOpen: 'mailBulk.open',
  bulkNextContent: 'mailBulk.nextContent',
  bulkPreview: 'mailBulk.previewInvite',
  bulkSend: 'mailBulk.sendBulk',
  outboxRetry: 'adminConsole.outbox.retry',
  completionRate: 'adminConsole.analytics.completionRate',
  seriesCompleted: 'adminConsole.series.completed',
  legendTotal: 'adminConsole.chart.legendTotal',
  range7d: 'adminConsole.range.7d',
};
