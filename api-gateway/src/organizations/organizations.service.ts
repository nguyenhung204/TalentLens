import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { extractEmailDomain } from '../auth/corporate-email';
import {
  OrganizationRepository,
  TransactionManager,
  UserRepository,
} from '../database';
import { CreateOrganizationDto, InviteOrganizationMemberDto } from './dto';

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly orgs: OrganizationRepository,
    private readonly userRepo: UserRepository,
  ) {}

  /** Legacy workspace creation — only for users who already have recruiter role. */
  async create(userId: string, dto: CreateOrganizationDto) {
    const user = await this.userRepo.findById(userId);
    const userRoles: string[] = user?.roles ?? [];
    if (!userRoles.includes('recruiter') && !userRoles.includes('admin')) {
      throw new ForbiddenException(
        'Only HR accounts can create organizations. Register as HR to get started.',
      );
    }

    try {
      const created = await this.tx.execute(async (client) => {
        const org = await this.orgs.create(client, {
          name: dto.name,
          slug: dto.slug,
        });
        await this.orgs.addOwner(client, org.id, userId);
        return org;
      });
      this.logger.log(`Organization ${created.id} created by ${userId}`);
      return created;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException('Organization slug is already in use');
      }
      throw error;
    }
  }

  async listMine(userId: string) {
    return this.orgs.listForUser(userId);
  }

  async get(userId: string, orgId: string) {
    const org = await this.orgs.findForUser(userId, orgId);
    if (!org) throw new NotFoundException('Organization not found');
    return org;
  }

  async inviteMember(
    userId: string,
    orgId: string,
    dto: InviteOrganizationMemberDto,
  ) {
    if (!(await this.orgs.isOwner(orgId, userId))) {
      throw new ForbiddenException('Only organization owners can add members');
    }

    const org = await this.orgs.findEmailDomain(orgId);
    if (!org) {
      throw new NotFoundException('Organization not found');
    }
    const orgDomain = org.email_domain;
    if (orgDomain) {
      const inviteDomain = extractEmailDomain(dto.email);
      if (inviteDomain !== orgDomain.toLowerCase()) {
        throw new ForbiddenException(
          `Invited email must use the company domain @${orgDomain}`,
        );
      }
    }

    const member = await this.userRepo.findIdentityByEmailInsensitive(
      dto.email,
    );
    if (!member) {
      throw new NotFoundException('User must register before being added');
    }

    await this.orgs.upsertHrMember(orgId, member.id);
    await this.userRepo.addRole(member.id, 'recruiter');
    return { org_id: orgId, user_id: member.id, role: 'hr' };
  }
}
