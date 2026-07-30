export interface OpenHour {
  day_of_week: number;
  open: boolean;
  open_time?: number;
  close_time?: number;
  [key: string]: unknown;
}

export interface Zone {
  id?: number;
  name?: string;
  full_name?: string;
  placeid?: string;
  country?: unknown;
}

export interface Club {
  id: number;
  name?: string;
  logo?: string;
  logo_url?: string;
  background?: string;
  background_url?: string;
  location?: Record<string, unknown>;
  zone?: Zone;
  attributes?: string[];
  openhours?: OpenHour[];
  props?: Record<string, unknown>;
  [key: string]: unknown;
}
