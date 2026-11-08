import { Injectable, NotFoundException } from '@nestjs/common';
import { DeadLetterRepository, OutboxEventRepository } from '../../database';
import { OUTBOX_SOURCE } from '../domain/dead-letter-rules';
import type { OutboxDetail } from '../domain/outbox-rules';
import { toOutboxItem } from './outbox-view';
import { redactPii } from '../pii-redaction';

/** `GET /admin/ops/outbox/:id` (E4): item + redacted payload + open DLQ id. */
@Injectable()
export class GetOutboxEventUseCase {
  constructor(
    private readonly outboxEvents: OutboxEventRepository,
    private readonly deadLetters: DeadLetterRepository,
  ) {}

  async execute(id: string): Promise<OutboxDetail> {
    const row = await this.outboxEvents.findAdminById(id);
    if (!row) throw new NotFoundException('Outbox event not found');
    const open = await this.deadLetters.findOpenBySourceEvent(
      OUTBOX_SOURCE,
      id,
    );
    return {
      ...toOutboxItem(row),
      payload: redactPii(row.payload),
      openDeadLetterId: open?.id ?? null,
    };
  }
}
