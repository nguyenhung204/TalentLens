import { apiJson, apiRequest } from '@/lib/api-client';
import type {
  CreateOrganizationInput,
  InviteOrganizationMemberInput,
  Organization,
  OrganizationDetail,
} from './types';

function organizationPath(organizationId: string): string {
  return `/organizations/${encodeURIComponent(organizationId)}`;
}

export function listOrganizations(): Promise<Organization[]> {
  return apiJson('/organizations', undefined, 'Failed to load organizations');
}

export function getOrganization(
  organizationId: string,
): Promise<OrganizationDetail> {
  return apiJson(
    organizationPath(organizationId),
    undefined,
    'Failed to load organization',
  );
}

export function createOrganization(
  input: CreateOrganizationInput,
): Promise<Organization> {
  return apiJson(
    '/organizations',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'Failed to create organization',
  );
}

export function inviteOrganizationMember(
  organizationId: string,
  input: InviteOrganizationMemberInput,
): Promise<Response> {
  return apiRequest(
    `${organizationPath(organizationId)}/members`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'Failed to invite member',
  );
}
