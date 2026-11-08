import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AdminOrganizationListQueryDto,
  AdminUserListQueryDto,
} from '../admin-users/admin-users.dto';
import {
  AdminPageQueryDto,
  AuditLogQueryDto,
  OutboxListQueryDto,
  ProblemSessionQueryDto,
} from './admin-ops.dto';
import { ADMIN_PAGE_MAX } from './domain/page';

/** Round 2: a huge `page` must be a 400 (validation), never a SQL OFFSET overflow (500). */
describe('admin list `page` upper bound', () => {
  const dtos = [
    AdminPageQueryDto,
    OutboxListQueryDto,
    ProblemSessionQueryDto,
    AdminOrganizationListQueryDto,
    AdminUserListQueryDto,
    AuditLogQueryDto,
  ] as const;

  async function errorsFor(
    Dto: (typeof dtos)[number],
    page: string,
  ): Promise<string[]> {
    const errors = await validate(
      plainToInstance(Dto as never, { page, pageSize: '100' }) as object,
    );
    return errors.map((e) => e.property);
  }

  it.each(dtos.map((d) => [d.name, d]))(
    '%s rejects page=1e17 and page=%s+1, accepts the max',
    async (_name, Dto) => {
      expect(await errorsFor(Dto, '100000000000000000')).toContain('page');
      expect(await errorsFor(Dto, String(ADMIN_PAGE_MAX + 1))).toContain(
        'page',
      );
      expect(await errorsFor(Dto, String(ADMIN_PAGE_MAX))).not.toContain(
        'page',
      );
    },
  );
});
