export type StorageMode = "privacy_vault" | "cloud_vault";
export type PlanCode = "beta_trial" | "founding_member" | "comped" | "pro_managed_sync";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled" | "comped";
export type PlatformRole = "superadmin" | "user";
export type HouseholdRole = "admin" | "member";
export type VaultOs = "macos" | "windows" | "linux";

export interface CloudUser {
  id: string;
  google_sub: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  platform_role: PlatformRole;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface HouseholdRecord {
  id: string;
  name: string;
  storage_mode: StorageMode;
  plan_code: PlanCode;
  subscription_status: SubscriptionStatus;
  trial_ends_at: string | null;
  max_members: number;
  created_at: string;
  updated_at: string;
}

export interface VaultRecord {
  id: string;
  household_id: string;
  device_name: string;
  os: VaultOs;
  app_version: string;
  is_primary: boolean;
  last_seen_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface Env {
  ASSETS?: Fetcher;
  VAULT_RELAY?: DurableObjectNamespace;
  HYPERDRIVE?: Hyperdrive;
  DATABASE_URL?: string;
  PUBLIC_URL?: string;
  EDITION?: string;
  DEFAULT_TRIAL_DAYS?: string;
  MAX_HOUSEHOLD_MEMBERS?: string;
  SUPERADMIN_EMAILS?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  SESSION_SIGNING_SECRET?: string;
}

export interface QueryResultRow {
  [column: string]: unknown;
}

export interface QueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number | null;
}

export interface DbExecutor {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
}

export type DbProbeStatus = "ok" | "unconfigured" | "error";

export interface DbProbeResult {
  status: DbProbeStatus;
  error?: string;
}
