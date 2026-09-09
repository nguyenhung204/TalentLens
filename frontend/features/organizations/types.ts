/** Organization summary returned by the workspace selector endpoint. */
export interface Organization {
  id: string;
  name: string;
  slug: string;
  role?: string;
  created_at?: string;
}

/** Full organization detail shown on the workspace page. */
export interface OrganizationDetail extends Organization {
  role: string;
  created_at: string;
}

export interface CreateOrganizationInput {
  name: string;
  slug: string;
}

export interface InviteOrganizationMemberInput {
  email: string;
}
