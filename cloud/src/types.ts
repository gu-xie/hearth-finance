export type StorageMode = "privacy_vault" | "cloud_vault";
export type PlanCode = "beta_trial" | "founding_member" | "comped" | "pro_managed_sync";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled" | "comped";
export type PlatformRole = "superadmin" | "user";
export type HouseholdRole = "admin" | "member";
export type InviteStatus = "pending" | "accepted" | "revoked";
export type WaitlistStatus = "pending" | "approved" | "dismissed";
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
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  max_members: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface HouseholdMemberView {
  user_id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  role: HouseholdRole;
  joined_at: string;
}

export interface PlatformInviteRecord {
  id: string;
  email: string;
  invited_by_user_id: string | null;
  trial_days: number;
  comped: boolean;
  note: string;
  status: InviteStatus;
  created_at: string;
  accepted_at: string | null;
}

export interface HouseholdInviteRecord {
  id: string;
  household_id: string;
  email: string;
  role: HouseholdRole;
  invited_by_user_id: string;
  status: InviteStatus;
  expires_at: string;
  created_at: string;
}

export interface WaitlistRequestRecord {
  id: string;
  email: string;
  name: string;
  note: string;
  status: WaitlistStatus;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by_user_id: string | null;
}

export interface SessionContext {
  session_id: string;
  expires_at: string;
  user: CloudUser;
  household: HouseholdRecord;
  household_role: HouseholdRole;
}

export interface EntitlementSummary {
  status: SubscriptionStatus;
  plan_code: PlanCode;
  is_writable: boolean;
  is_trial_expired: boolean;
  trial_ends_at: string | null;
  days_remaining: number | null;
  read_only_reason: string | null;
}

export interface AdminHouseholdOverview {
  household: HouseholdRecord;
  entitlement: EntitlementSummary;
  member_count: number;
  vault_count: number;
  primary_vault_device_name: string | null;
  primary_vault_last_seen_at: string | null;
  ai_decision_calls_month: number;
  ai_insights_calls_month: number;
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

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  picture: string | null;
}

export interface GoogleOAuthClient {
  exchangeAndVerify(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    expectedNonce: string;
    clientId: string;
    clientSecret: string;
  }): Promise<VerifiedGoogleIdentity>;
}

export interface EmailSender {
  sendPlatformInvite(params: {
    to: string;
    publicUrl: string;
    trialDays: number;
    comped: boolean;
  }): Promise<void>;
  sendHouseholdInvite(params: {
    to: string;
    publicUrl: string;
    householdName: string;
    inviterName: string;
  }): Promise<void>;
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
  PLATFORM_AI_DECISION_URL?: string;
  PLATFORM_AI_INSIGHTS_URL?: string;
  PLATFORM_AI_API_KEY?: string;
  TRIAL_AI_DECIDE_QUOTA?: string;
  TRIAL_AI_INSIGHTS_QUOTA?: string;
  PAID_AI_DECIDE_QUOTA?: string;
  PAID_AI_INSIGHTS_QUOTA?: string;
  CLOUD_VAULT_ORIGIN?: string;
  CLOUD_VAULT_SHARED_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_FOUNDING_MEMBER?: string;
  STRIPE_PRICE_PRO_MANAGED_SYNC?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  MANAGED_PLAID_ENABLED?: string;
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  PLAID_ENV?: string;
  LATEST_VAULT_VERSION?: string;
  GITHUB_TOKEN?: string;
}

export interface VaultAuthContext {
  vault: VaultRecord;
  household: HouseholdRecord;
}

export interface AiUsageRecord {
  household_id: string;
  year_month: string;
  decision_calls: number;
  insights_calls: number;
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
