// Compatibility entry point for existing imports. New code belongs to the
// campaign feature, where API types, queries, and mutations stay together.
export {
  campaignKeys,
  useCampaignsQuery,
  useDeleteCampaignMutation,
  type Campaign,
} from '@/features/campaigns/queries';
