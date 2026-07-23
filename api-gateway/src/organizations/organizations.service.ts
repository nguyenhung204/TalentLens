import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Pool } from 'pg';
import { extractEmailDomain } from '../auth/corporate-email';
import { PG_POOL } from '../interviews/pg.provider';
import { CreateOrganizationDto, InviteOrganizationMemberDto } from './dto';

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Legacy workspace creation — only for users who already have recruiter role. */
  async create(userId: string, dto: CreateOrganizationDto) {
    const roles = await this.pool.query(
      `SELECT roles FROM users WHERE id = $1`,
      [userId],
    );
    const userRoles: string[] = roles.rows[0]?.roles ?? [];
    if (
      !userRoles.includes('recruiter') &&
      !userRoles.includes('admin')
    ) {
      throw new ForbiddenException(
        'Only HR accounts can create organizations. Register as HR to get started.',
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const created = await client.query(
        `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING *`,
        [dto.name, dto.slug],
      );
      await client.query(
        `INSERT INTO organization_members (org_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [created.rows[0].id, userId],
      );
      await client.query('COMMIT');
      this.logger.log(
        `Organization ${created.rows[0].id} created by ${userId}`,
      );
      return created.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('Organization slug is already in use');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async listMine(userId: string) {
    const result = await this.pool.query(
      `SELECT o.*, om.role
       FROM organizations o
       JOIN organization_members om ON om.org_id = o.id
       WHERE om.user_id = $1 ORDER BY o.created_at DESC`,
      [userId],
    );
    return result.rows;
  }

  async get(userId: string, orgId: string) {
    const result = await this.pool.query(
      `SELECT o.*, om.role
       FROM organizations o
       JOIN organization_members om ON om.org_id = o.id
       WHERE o.id = $1 AND om.user_id = $2`,
      [orgId, userId],
    );
    if (!result.rows[0]) throw new NotFoundException('Organization not found');
    return result.rows[0];
  }

  async inviteMember(
    userId: string,
    orgId: string,
    dto: InviteOrganizationMemberDto,
  ) {
    const owner = await this.pool.query(
      `SELECT 1 FROM organization_members
       WHERE org_id = $1 AND user_id = $2 AND role = 'owner'`,
      [orgId, userId],
    );
    if (!owner.rows[0]) {
      throw new ForbiddenException('Only organization owners can add members');
    }

    const org = await this.pool.query(
      `SELECT email_domain FROM organizations WHERE id = $1`,
      [orgId],
    );
    if (!org.rows[0]) {
      throw new NotFoundException('Organization not found');
    }
    const orgDomain = org.rows[0].email_domain as string | null;
    if (orgDomain) {
      const inviteDomain = extractEmailDomain(dto.email);
      if (inviteDomain !== orgDomain.toLowerCase()) {
        throw new ForbiddenException(
          `Invited email must use the company domain @${orgDomain}`,
        );
      }
    }

    const member = await this.pool.query(
      `SELECT id, email FROM users WHERE lower(email) = lower($1)`,
      [dto.email],
    );
    if (!member.rows[0]) {
      throw new NotFoundException('User must register before being added');
    }

    await this.pool.query(
      `INSERT INTO organization_members (org_id, user_id, role)
       VALUES ($1, $2, 'hr')
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'hr'`,
      [orgId, member.rows[0].id],
    );
    await this.pool.query(
      `UPDATE users SET roles =
         CASE WHEN roles @> ARRAY['recruiter']::text[] THEN roles
              ELSE array_append(roles, 'recruiter') END
       WHERE id = $1`,
      [member.rows[0].id],
    );
    return { org_id: orgId, user_id: member.rows[0].id, role: 'hr' };
  }
}
