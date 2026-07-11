export interface Profile {
  id: string;
  user_id: string;
  full_name: string;
  phone: string | null;
  bio: string | null;
  skills: string[] | null;
  experience_years: number | null;
  created_at: string;
  updated_at: string;
}

export interface ProfileFormData {
  full_name: string;
  phone: string;
  bio: string;
  skills: string[];
  experience_years: number | null;
}
