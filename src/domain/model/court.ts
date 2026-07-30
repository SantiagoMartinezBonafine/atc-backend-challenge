export interface CourtAttributes {
  floor?: string;
  light?: boolean;
  roofed?: boolean;
  beelup?: boolean;
  [key: string]: unknown;
}

export interface Court {
  id: number;
  name?: string;
  attributes?: CourtAttributes;
  sports?: unknown[];
  [key: string]: unknown;
}
