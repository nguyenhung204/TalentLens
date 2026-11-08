import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuditLogRepository, TransactionManager } from '../../database';
import { ADMIN_QUERY_TIMEOUT_MS } from '../../database/repositories/ops-trend.repository';
import { adminError } from '../admin-errors';
import {
  AuditLogFilter,
  AuditLogItem,
  toAuditItem,
  toAuditSearchFilter,
} from '../admin-audit.service';
import { Paginated, resolveAdminPage, toPaginated } from '../domain/page';

/** Numbered pages only reach the newest 10 000 rows; older history needs a date filter. */
export const AUDIT_PAGE_DEPTH_MAX = 10_000;
const PG_QUERY_CANCELED = '57014';

/**
 * `GET /admin/ops/audit-logs?page=..` (E7 numbered-page mode). The count and
 * page run in one transaction under a 5 s statement timeout; hitting it
 * answers 503 QUERY_TIMEOUT (like trends) so the UI can suggest a date filter.
 */
@Injectable()
export class ListAuditPageUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly auditLogs: AuditLogRepository,
  ) {}

  async execute(
    filter: AuditLogFilter & { page?: number; pageSize?: number },
  ): Promise<Paginated<AuditLogItem>> {
    const { page, pageSize, offset } = resolveAdminPage(filter);
    if (page * pageSize > AUDIT_PAGE_DEPTH_MAX) {
      throw adminError(
        BadRequestException,
        'PAGE_TOO_DEEP',
        `Only the newest ${AUDIT_PAGE_DEPTH_MAX} entries can be paged; filter by date`,
      );
    }
    const search = toAuditSearchFilter(filter);
    const { rows, total } = await this.tx
      .execute((client) =>
        this.auditLogs.searchPage(client, search, {
          limit: pageSize,
          offset,
          timeoutMs: ADMIN_QUERY_TIMEOUT_MS,
        }),
      )
      .catch((error: unknown) => {
        if ((error as { code?: unknown })?.code !== PG_QUERY_CANCELED) {
          throw error;
        }
        throw adminError(
          ServiceUnavailableException,
          'QUERY_TIMEOUT',
          'Audit log query timed out; filter by date',
        );
      });
    return toPaginated(rows.map(toAuditItem), total, page, pageSize);
  }
}
