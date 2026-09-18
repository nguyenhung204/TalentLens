'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getMailLibrary,
  createCustomMailTemplate,
  updateCustomMailTemplate,
} from './api';
import type { MailCustomTemplate, MailLibrary } from './types';

export const mailLibraryKeys = {
  all: ['mail-library'] as const,
  list: (organizationId: string) =>
    ['mail-library', 'list', organizationId] as const,
};

/** Load the mail library (designs + templates) for the current organization. */
export function useMailLibraryQuery(
  organizationId: string | null | undefined,
) {
  return useQuery<MailLibrary>({
    queryKey: mailLibraryKeys.list(organizationId ?? ''),
    queryFn: () => getMailLibrary(),
    enabled: Boolean(organizationId),
  });
}

/** Invalidate the mail library list. */
export function useInvalidateMailLibrary() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      queryKey: mailLibraryKeys.all,
    });
  };
}

/** Create a reusable custom mail template. */
export function useCreateCustomMailTemplateMutation(
  organizationId: string | null | undefined,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      name: string;
      subject: string;
      body: string;
      language: 'en' | 'vi';
      design_html?: string;
      design_version_id?: string;
      organization_design_id?: string;
    }) => {
      if (!organizationId) throw new Error('Organization required');
      return createCustomMailTemplate({ organization_id: organizationId, ...input });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: mailLibraryKeys.list(organizationId ?? ''),
      });
    },
  });
}

/** Update an existing reusable custom mail template. */
export function useUpdateCustomMailTemplateMutation(
  organizationId: string | null | undefined,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: string;
      input: {
        name?: string;
        design_html?: string;
        content?: { subject: string; body: string; language: 'en' | 'vi' };
      };
    }) => updateCustomMailTemplate(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: mailLibraryKeys.list(organizationId ?? ''),
      });
    },
  });
}
