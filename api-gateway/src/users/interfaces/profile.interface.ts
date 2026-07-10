export interface Profile {
  id: string;
  user_id: string;
  full_name: string;
  phone: string | null;
  bio: string | null;
  skills: string[] | null;
  experience_years: number | null;
  created_at: Date;
  updated_at: Date;
}
