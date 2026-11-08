import { Injectable } from '@nestjs/common';
import { OutboxEventRepository } from '../../database';
import { resolveAdminPage, toPaginated, type Paginated } from '../domain/page';
import type { OutboxItem, OutboxListStatus } from '../domain/outbox-rules';
import { toOutboxItem } from './outbox-view';

export interface OutboxListQuery {
  status?: OutboxListStatus;
  topic?: string;
  page?: number;
  pageSize?: number;
}

/** `GET /admin/ops/outbox` (E3): failed by default, newest first, no payload. */
@Injectable()
export class ListOutboxUseCase {
  constructor(private readonly outboxEvents: OutboxEventRepository) {}

  async execute(query: OutboxListQuery): Promise<Paginated<OutboxItem>> {
    const page = resolveAdminPage(query);
    const topic = query.topic?.trim() || undefined;
    const { rows, total } = await this.outboxEvents.listAdmin(
      { status: query.status ?? 'failed', topic },
      { limit: page.pageSize, offset: page.offset },
    );
    return toPaginated(rows.map(toOutboxItem), total, page.page, page.pageSize);
  }
}
