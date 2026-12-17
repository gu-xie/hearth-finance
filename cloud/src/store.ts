import { normalizeEmail, randomHex } from "./crypto";
import { computeEntitlement } from "./entitlements";
import type {
  AdminHouseholdOverview,
  CloudUser,
  DbExecutor,
  HouseholdInviteRecord,
  HouseholdMemberView,
  HouseholdRecord,
  HouseholdRole,
  PlatformInviteRecord,
  PlatformRole,
  SessionContext,
  WaitlistRequestRecord,
  WaitlistStatus,
} from "./types";

export interface ControlPlaneStore {
  // Users & Sessions
  findUserByGoogleSub(sub: string): Promise<CloudUser | null>;
  findPrimaryMembershipForUser(
    userId: string,
  ): Promise<{ household: HouseholdRecord; role: HouseholdRole } | null>;
  updateUserLogin(userId: string, displayName: string, avatarUrl: string | null): Promise<CloudUser>;
  createUserWithNewHousehold(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    platformRole: PlatformRole;
    householdName: string;
    maxMembers: number;
    trialDays: number | null;
    comped: boolean;
  }): Promise<{ user: CloudUser; household: HouseholdRecord; role: HouseholdRole }>;
  createUserInExistingHousehold(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    householdId: string;
    role: HouseholdRole;
  }): Promise<{ user: CloudUser; household: HouseholdRecord; role: HouseholdRole }>;
  createSession(params: {
    userId: string;
    activeHouseholdId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<string>;
  findSessionByTokenHash(tokenHash: string, nowIso: string): Promise<SessionContext | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;

  // Platform invites (whitelist)
  findPendingPlatformInviteByEmail(email: string): Promise<PlatformInviteRecord | null>;
  markPlatformInviteAccepted(inviteId: string): Promise<void>;
  createPlatformInvite(params: {
    email: string;
    invitedByUserId: string | null;
    trialDays: number;
    comped: boolean;
    note: string;
  }): Promise<PlatformInviteRecord>;

  // Household members & partner invites
  listHouseholdMembers(householdId: string): Promise<HouseholdMemberView[]>;
  countHouseholdSeatsUsed(householdId: string, nowIso: string): Promise<number>;
  findPendingHouseholdInviteByEmail(
    email: string,
    nowIso: string,
  ): Promise<HouseholdInviteRecord | null>;
  listHouseholdInvites(householdId: string): Promise<HouseholdInviteRecord[]>;
  createHouseholdInvite(params: {
    householdId: string;
    email: string;
    role: HouseholdRole;
    invitedByUserId: string;
    expiresAt: string;
  }): Promise<HouseholdInviteRecord>;
  revokeHouseholdInvite(householdId: string, inviteId: string): Promise<boolean>;
  markHouseholdInviteAccepted(inviteId: string): Promise<void>;

  // Waitlist
  upsertWaitlistRequest(params: {
    email: string;
    name: string;
    note: string;
  }): Promise<{ record: WaitlistRequestRecord; created: boolean }>;
  markWaitlistApprovedByEmail(email: string): Promise<void>;

  // Admin & Household Lifecycle
  listWaitlistRequests(): Promise<WaitlistRequestRecord[]>;
  updateWaitlistStatus(
    id: string,
    status: WaitlistStatus,
    reviewerUserId: string,
  ): Promise<WaitlistRequestRecord | null>;
  listPlatformInvites(): Promise<PlatformInviteRecord[]>;
  revokePlatformInvite(id: string): Promise<boolean>;
  listHouseholdsOverview(): Promise<AdminHouseholdOverview[]>;
  extendHouseholdTrial(householdId: string, addDays: number): Promise<HouseholdRecord | null>;
  setHouseholdComped(householdId: string, comped: boolean): Promise<HouseholdRecord | null>;
  softDeleteHousehold(householdId: string): Promise<boolean>;
}

function makeId(prefix: string): string {
  return `${prefix}-${randomHex(12)}`;
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toIsoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

function mapUser(r: Record<string, unknown>): CloudUser {
  return {
    id: String(r.id),
    google_sub: String(r.google_sub),
    email: String(r.email),
    display_name: String(r.display_name),
    avatar_url: r.avatar_url == null ? null : String(r.avatar_url),
    platform_role: (r.platform_role === "superadmin" ? "superadmin" : "user") as PlatformRole,
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
    last_login_at: toIsoOrNull(r.last_login_at),
  };
}

function mapHousehold(r: Record<string, unknown>): HouseholdRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    storage_mode: r.storage_mode === "cloud_vault" ? "cloud_vault" : "privacy_vault",
    plan_code: String(r.plan_code) as HouseholdRecord["plan_code"],
    subscription_status: String(r.subscription_status) as HouseholdRecord["subscription_status"],
    trial_ends_at: toIsoOrNull(r.trial_ends_at),
    stripe_customer_id: r.stripe_customer_id == null ? null : String(r.stripe_customer_id),
    stripe_subscription_id:
      r.stripe_subscription_id == null ? null : String(r.stripe_subscription_id),
    max_members: Number(r.max_members),
    created_at: toIso(r.created_at),
    updated_at: toIso(r.updated_at),
    deleted_at: toIsoOrNull(r.deleted_at),
  };
}

function mapPlatformInvite(r: Record<string, unknown>): PlatformInviteRecord {
  return {
    id: String(r.id),
    email: String(r.email),
    invited_by_user_id: r.invited_by_user_id == null ? null : String(r.invited_by_user_id),
    trial_days: Number(r.trial_days),
    comped: Boolean(r.comped),
    note: String(r.note ?? ""),
    status: String(r.status) as PlatformInviteRecord["status"],
    created_at: toIso(r.created_at),
    accepted_at: toIsoOrNull(r.accepted_at),
  };
}

function mapHouseholdInvite(r: Record<string, unknown>): HouseholdInviteRecord {
  return {
    id: String(r.id),
    household_id: String(r.household_id),
    email: String(r.email),
    role: r.role === "admin" ? "admin" : "member",
    invited_by_user_id: String(r.invited_by_user_id),
    status: String(r.status) as HouseholdInviteRecord["status"],
    expires_at: toIso(r.expires_at),
    created_at: toIso(r.created_at),
  };
}

function mapWaitlist(r: Record<string, unknown>): WaitlistRequestRecord {
  return {
    id: String(r.id),
    email: String(r.email),
    name: String(r.name ?? ""),
    note: String(r.note ?? ""),
    status: String(r.status) as WaitlistRequestRecord["status"],
    created_at: toIso(r.created_at),
    reviewed_at: toIsoOrNull(r.reviewed_at),
    reviewed_by_user_id: r.reviewed_by_user_id == null ? null : String(r.reviewed_by_user_id),
  };
}

export class PostgresControlPlaneStore implements ControlPlaneStore {
  constructor(private readonly db: DbExecutor) {}

  async findUserByGoogleSub(sub: string): Promise<CloudUser | null> {
    const res = await this.db.query("SELECT * FROM users WHERE google_sub = $1", [sub]);
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async findPrimaryMembershipForUser(
    userId: string,
  ): Promise<{ household: HouseholdRecord; role: HouseholdRole } | null> {
    const res = await this.db.query(
      `SELECT h.*, hm.role AS member_role
       FROM household_members hm
       JOIN households h ON h.id = hm.household_id
       WHERE hm.user_id = $1 AND h.deleted_at IS NULL
       ORDER BY hm.joined_at ASC
       LIMIT 1`,
      [userId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      household: mapHousehold(row),
      role: row.member_role === "admin" ? "admin" : "member",
    };
  }

  async updateUserLogin(
    userId: string,
    displayName: string,
    avatarUrl: string | null,
  ): Promise<CloudUser> {
    const res = await this.db.query(
      `UPDATE users
       SET display_name = $2, avatar_url = $3, last_login_at = NOW(), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [userId, displayName, avatarUrl],
    );
    return mapUser(res.rows[0]);
  }

  async createUserWithNewHousehold(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    platformRole: PlatformRole;
    householdName: string;
    maxMembers: number;
    trialDays: number | null;
    comped: boolean;
  }): Promise<{ user: CloudUser; household: HouseholdRecord; role: HouseholdRole }> {
    const userId = makeId("user");
    const householdId = makeId("hh");
    const email = normalizeEmail(params.email);
    const planCode = params.comped ? "comped" : "beta_trial";
    const status = params.comped ? "comped" : "trialing";
    const trialEndsAt =
      params.comped || params.trialDays === null
        ? null
        : new Date(Date.now() + params.trialDays * 86_400_000).toISOString();

    await this.db.query("BEGIN");
    try {
      const userRes = await this.db.query(
        `INSERT INTO users (id, google_sub, email, display_name, avatar_url, platform_role, last_login_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         RETURNING *`,
        [
          userId,
          params.googleSub,
          email,
          params.displayName,
          params.avatarUrl,
          params.platformRole,
        ],
      );
      const hhRes = await this.db.query(
        `INSERT INTO households (id, name, storage_mode, plan_code, subscription_status, trial_ends_at, max_members)
         VALUES ($1, $2, 'privacy_vault', $3, $4, $5, $6)
         RETURNING *`,
        [householdId, params.householdName, planCode, status, trialEndsAt, params.maxMembers],
      );
      await this.db.query(
        `INSERT INTO household_members (household_id, user_id, role)
         VALUES ($1, $2, 'admin')`,
        [householdId, userId],
      );
      await this.db.query("COMMIT");
      return {
        user: mapUser(userRes.rows[0]),
        household: mapHousehold(hhRes.rows[0]),
        role: "admin",
      };
    } catch (err) {
      await this.db.query("ROLLBACK");
      throw err;
    }
  }

  async createUserInExistingHousehold(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    householdId: string;
    role: HouseholdRole;
  }): Promise<{ user: CloudUser; household: HouseholdRecord; role: HouseholdRole }> {
    const userId = makeId("user");
    const email = normalizeEmail(params.email);

    await this.db.query("BEGIN");
    try {
      const userRes = await this.db.query(
        `INSERT INTO users (id, google_sub, email, display_name, avatar_url, platform_role, last_login_at)
         VALUES ($1, $2, $3, $4, $5, 'user', NOW())
         RETURNING *`,
        [userId, params.googleSub, email, params.displayName, params.avatarUrl],
      );
      await this.db.query(
        `INSERT INTO household_members (household_id, user_id, role)
         VALUES ($1, $2, $3)`,
        [params.householdId, userId, params.role],
      );
      const hhRes = await this.db.query(
        `SELECT * FROM households WHERE id = $1 AND deleted_at IS NULL`,
        [params.householdId],
      );
      if (!hhRes.rows[0]) {
        throw new Error("Target household not found");
      }
      await this.db.query("COMMIT");
      return {
        user: mapUser(userRes.rows[0]),
        household: mapHousehold(hhRes.rows[0]),
        role: params.role,
      };
    } catch (err) {
      await this.db.query("ROLLBACK");
      throw err;
    }
  }

  async createSession(params: {
    userId: string;
    activeHouseholdId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<string> {
    const id = makeId("sess");
    await this.db.query(
      `INSERT INTO sessions (id, user_id, active_household_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, params.userId, params.activeHouseholdId, params.tokenHash, params.expiresAt],
    );
    return id;
  }

  async findSessionByTokenHash(tokenHash: string, nowIso: string): Promise<SessionContext | null> {
    const res = await this.db.query(
      `SELECT
         s.id AS session_id,
         s.expires_at AS session_expires_at,
         u.id AS u_id, u.google_sub AS u_google_sub, u.email AS u_email,
         u.display_name AS u_display_name, u.avatar_url AS u_avatar_url,
         u.platform_role AS u_platform_role, u.created_at AS u_created_at,
         u.updated_at AS u_updated_at, u.last_login_at AS u_last_login_at,
         h.id AS h_id, h.name AS h_name, h.storage_mode AS h_storage_mode,
         h.plan_code AS h_plan_code, h.subscription_status AS h_subscription_status,
         h.trial_ends_at AS h_trial_ends_at, h.stripe_customer_id AS h_stripe_customer_id,
         h.stripe_subscription_id AS h_stripe_subscription_id, h.max_members AS h_max_members,
         h.created_at AS h_created_at, h.updated_at AS h_updated_at, h.deleted_at AS h_deleted_at,
         hm.role AS member_role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN households h ON h.id = s.active_household_id AND h.deleted_at IS NULL
       JOIN household_members hm ON hm.household_id = h.id AND hm.user_id = u.id
       WHERE s.token_hash = $1 AND s.expires_at > $2`,
      [tokenHash, nowIso],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      session_id: String(r.session_id),
      expires_at: toIso(r.session_expires_at),
      user: mapUser({
        id: r.u_id,
        google_sub: r.u_google_sub,
        email: r.u_email,
        display_name: r.u_display_name,
        avatar_url: r.u_avatar_url,
        platform_role: r.u_platform_role,
        created_at: r.u_created_at,
        updated_at: r.u_updated_at,
        last_login_at: r.u_last_login_at,
      }),
      household: mapHousehold({
        id: r.h_id,
        name: r.h_name,
        storage_mode: r.h_storage_mode,
        plan_code: r.h_plan_code,
        subscription_status: r.h_subscription_status,
        trial_ends_at: r.h_trial_ends_at,
        stripe_customer_id: r.h_stripe_customer_id,
        stripe_subscription_id: r.h_stripe_subscription_id,
        max_members: r.h_max_members,
        created_at: r.h_created_at,
        updated_at: r.h_updated_at,
        deleted_at: r.h_deleted_at,
      }),
      household_role: r.member_role === "admin" ? "admin" : "member",
    };
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.db.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]);
  }

  async findPendingPlatformInviteByEmail(email: string): Promise<PlatformInviteRecord | null> {
    const res = await this.db.query(
      `SELECT * FROM platform_invites WHERE email = $1 AND status = 'pending'`,
      [normalizeEmail(email)],
    );
    return res.rows[0] ? mapPlatformInvite(res.rows[0]) : null;
  }

  async markPlatformInviteAccepted(inviteId: string): Promise<void> {
    await this.db.query(
      `UPDATE platform_invites SET status = 'accepted', accepted_at = NOW() WHERE id = $1`,
      [inviteId],
    );
  }

  async createPlatformInvite(params: {
    email: string;
    invitedByUserId: string | null;
    trialDays: number;
    comped: boolean;
    note: string;
  }): Promise<PlatformInviteRecord> {
    const id = makeId("pinv");
    const res = await this.db.query(
      `INSERT INTO platform_invites (id, email, invited_by_user_id, trial_days, comped, note, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending')
       ON CONFLICT (email) DO UPDATE SET
         invited_by_user_id = EXCLUDED.invited_by_user_id,
         trial_days = EXCLUDED.trial_days,
         comped = EXCLUDED.comped,
         note = EXCLUDED.note,
         status = 'pending',
         accepted_at = NULL
       RETURNING *`,
      [
        id,
        normalizeEmail(params.email),
        params.invitedByUserId,
        params.trialDays,
        params.comped,
        params.note,
      ],
    );
    return mapPlatformInvite(res.rows[0]);
  }

  async listHouseholdMembers(householdId: string): Promise<HouseholdMemberView[]> {
    const res = await this.db.query(
      `SELECT u.id AS user_id, u.email, u.display_name, u.avatar_url, hm.role, hm.joined_at
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       WHERE hm.household_id = $1
       ORDER BY hm.joined_at ASC`,
      [householdId],
    );
    return res.rows.map((r) => ({
      user_id: String(r.user_id),
      email: String(r.email),
      display_name: String(r.display_name),
      avatar_url: r.avatar_url == null ? null : String(r.avatar_url),
      role: r.role === "admin" ? "admin" : "member",
      joined_at: toIso(r.joined_at),
    }));
  }

  async countHouseholdSeatsUsed(householdId: string, nowIso: string): Promise<number> {
    const res = await this.db.query(
      `SELECT
         (SELECT COUNT(*)::int FROM household_members WHERE household_id = $1) +
         (SELECT COUNT(*)::int FROM household_invites
          WHERE household_id = $1 AND status = 'pending' AND expires_at > $2) AS total`,
      [householdId, nowIso],
    );
    return Number(res.rows[0]?.total ?? 0);
  }

  async findPendingHouseholdInviteByEmail(
    email: string,
    nowIso: string,
  ): Promise<HouseholdInviteRecord | null> {
    const res = await this.db.query(
      `SELECT * FROM household_invites
       WHERE email = $1 AND status = 'pending' AND expires_at > $2
       ORDER BY created_at ASC
       LIMIT 1`,
      [normalizeEmail(email), nowIso],
    );
    return res.rows[0] ? mapHouseholdInvite(res.rows[0]) : null;
  }

  async listHouseholdInvites(householdId: string): Promise<HouseholdInviteRecord[]> {
    const res = await this.db.query(
      `SELECT * FROM household_invites WHERE household_id = $1 ORDER BY created_at DESC`,
      [householdId],
    );
    return res.rows.map(mapHouseholdInvite);
  }

  async createHouseholdInvite(params: {
    householdId: string;
    email: string;
    role: HouseholdRole;
    invitedByUserId: string;
    expiresAt: string;
  }): Promise<HouseholdInviteRecord> {
    const id = makeId("hinv");
    const res = await this.db.query(
      `INSERT INTO household_invites (id, household_id, email, role, invited_by_user_id, expires_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending')
       RETURNING *`,
      [
        id,
        params.householdId,
        normalizeEmail(params.email),
        params.role,
        params.invitedByUserId,
        params.expiresAt,
      ],
    );
    return mapHouseholdInvite(res.rows[0]);
  }

  async revokeHouseholdInvite(householdId: string, inviteId: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE household_invites
       SET status = 'revoked'
       WHERE id = $1 AND household_id = $2 AND status = 'pending'`,
      [inviteId, householdId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async markHouseholdInviteAccepted(inviteId: string): Promise<void> {
    await this.db.query(`UPDATE household_invites SET status = 'accepted' WHERE id = $1`, [
      inviteId,
    ]);
  }

  async upsertWaitlistRequest(params: {
    email: string;
    name: string;
    note: string;
  }): Promise<{ record: WaitlistRequestRecord; created: boolean }> {
    const email = normalizeEmail(params.email);
    const existing = await this.db.query("SELECT * FROM waitlist_requests WHERE email = $1", [
      email,
    ]);
    if (existing.rows[0]) {
      const updated = await this.db.query(
        `UPDATE waitlist_requests
         SET name = COALESCE(NULLIF($2, ''), name),
             note = COALESCE(NULLIF($3, ''), note)
         WHERE email = $1
         RETURNING *`,
        [email, params.name.trim(), params.note.trim()],
      );
      return { record: mapWaitlist(updated.rows[0]), created: false };
    }
    const id = makeId("wl");
    const inserted = await this.db.query(
      `INSERT INTO waitlist_requests (id, email, name, note, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING *`,
      [id, email, params.name.trim(), params.note.trim()],
    );
    return { record: mapWaitlist(inserted.rows[0]), created: true };
  }

  async markWaitlistApprovedByEmail(email: string): Promise<void> {
    await this.db.query(
      `UPDATE waitlist_requests
       SET status = 'approved', reviewed_at = NOW()
       WHERE email = $1 AND status = 'pending'`,
      [normalizeEmail(email)],
    );
  }

  async listWaitlistRequests(): Promise<WaitlistRequestRecord[]> {
    const res = await this.db.query(
      `SELECT * FROM waitlist_requests ORDER BY
         CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
         created_at DESC`,
    );
    return res.rows.map(mapWaitlist);
  }

  async updateWaitlistStatus(
    id: string,
    status: WaitlistStatus,
    reviewerUserId: string,
  ): Promise<WaitlistRequestRecord | null> {
    const res = await this.db.query(
      `UPDATE waitlist_requests
       SET status = $2, reviewed_at = NOW(), reviewed_by_user_id = $3
       WHERE id = $1
       RETURNING *`,
      [id, status, reviewerUserId],
    );
    return res.rows[0] ? mapWaitlist(res.rows[0]) : null;
  }

  async listPlatformInvites(): Promise<PlatformInviteRecord[]> {
    const res = await this.db.query(
      `SELECT * FROM platform_invites ORDER BY created_at DESC`,
    );
    return res.rows.map(mapPlatformInvite);
  }

  async revokePlatformInvite(id: string): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE platform_invites SET status = 'revoked' WHERE id = $1 AND status = 'pending'`,
      [id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listHouseholdsOverview(): Promise<AdminHouseholdOverview[]> {
    const yearMonth = new Date().toISOString().slice(0, 7);
    const res = await this.db.query(
      `SELECT
         h.*,
         (SELECT COUNT(*)::int FROM household_members hm WHERE hm.household_id = h.id) AS member_count,
         (SELECT COUNT(*)::int FROM vaults v WHERE v.household_id = h.id AND v.revoked_at IS NULL) AS vault_count,
         pv.device_name AS primary_vault_device_name,
         pv.last_seen_at AS primary_vault_last_seen_at,
         COALESCE(ai.decision_calls, 0) AS ai_decision_calls_month,
         COALESCE(ai.insights_calls, 0) AS ai_insights_calls_month
       FROM households h
       LEFT JOIN vaults pv
         ON pv.household_id = h.id AND pv.is_primary = TRUE AND pv.revoked_at IS NULL
       LEFT JOIN ai_usage_monthly ai
         ON ai.household_id = h.id AND ai.year_month = $1
       WHERE h.deleted_at IS NULL
       ORDER BY h.created_at DESC`,
      [yearMonth],
    );
    return res.rows.map((r) => {
      const household = mapHousehold(r);
      return {
        household,
        entitlement: computeEntitlement(household),
        member_count: Number(r.member_count ?? 0),
        vault_count: Number(r.vault_count ?? 0),
        primary_vault_device_name:
          r.primary_vault_device_name == null ? null : String(r.primary_vault_device_name),
        primary_vault_last_seen_at: toIsoOrNull(r.primary_vault_last_seen_at),
        ai_decision_calls_month: Number(r.ai_decision_calls_month ?? 0),
        ai_insights_calls_month: Number(r.ai_insights_calls_month ?? 0),
      };
    });
  }

  async extendHouseholdTrial(householdId: string, addDays: number): Promise<HouseholdRecord | null> {
    const res = await this.db.query(
      `UPDATE households
       SET subscription_status = CASE
             WHEN subscription_status IN ('comped', 'active') THEN subscription_status
             ELSE 'trialing'
           END,
           trial_ends_at = GREATEST(COALESCE(trial_ends_at, NOW()), NOW()) + ($2 || ' days')::interval,
           updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING *`,
      [householdId, String(addDays)],
    );
    return res.rows[0] ? mapHousehold(res.rows[0]) : null;
  }

  async setHouseholdComped(householdId: string, comped: boolean): Promise<HouseholdRecord | null> {
    const res = await this.db.query(
      `UPDATE households
       SET subscription_status = CASE WHEN $2 THEN 'comped' ELSE 'trialing' END,
           plan_code = CASE WHEN $2 THEN 'comped' ELSE 'beta_trial' END,
           trial_ends_at = CASE
             WHEN $2 THEN NULL
             ELSE GREATEST(COALESCE(trial_ends_at, NOW()), NOW() + interval '14 days')
           END,
           updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING *`,
      [householdId, comped],
    );
    return res.rows[0] ? mapHousehold(res.rows[0]) : null;
  }

  async softDeleteHousehold(householdId: string): Promise<boolean> {
    await this.db.query("BEGIN");
    try {
      const res = await this.db.query(
        `UPDATE households SET deleted_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND deleted_at IS NULL`,
        [householdId],
      );
      if ((res.rowCount ?? 0) === 0) {
        await this.db.query("ROLLBACK");
        return false;
      }
      await this.db.query(`UPDATE vaults SET revoked_at = NOW() WHERE household_id = $1`, [
        householdId,
      ]);
      await this.db.query(`DELETE FROM sessions WHERE active_household_id = $1`, [householdId]);
      await this.db.query(
        `UPDATE household_invites SET status = 'revoked' WHERE household_id = $1 AND status = 'pending'`,
        [householdId],
      );
      await this.db.query("COMMIT");
      return true;
    } catch (err) {
      await this.db.query("ROLLBACK");
      throw err;
    }
  }
}

/**
 * Complete in-memory `ControlPlaneStore` used by deterministic Vitest suites.
 */
export class InMemoryControlPlaneStore implements ControlPlaneStore {
  readonly users = new Map<string, CloudUser>();
  readonly households = new Map<string, HouseholdRecord>();
  readonly memberships: Array<{
    household_id: string;
    user_id: string;
    role: HouseholdRole;
    joined_at: string;
  }> = [];
  readonly platformInvites = new Map<string, PlatformInviteRecord>();
  readonly householdInvites = new Map<string, HouseholdInviteRecord>();
  readonly waitlist = new Map<string, WaitlistRequestRecord>();
  readonly sessions = new Map<
    string,
    { id: string; user_id: string; active_household_id: string; token_hash: string; expires_at: string }
  >();

  async findUserByGoogleSub(sub: string): Promise<CloudUser | null> {
    for (const u of this.users.values()) {
      if (u.google_sub === sub) return { ...u };
    }
    return null;
  }

  async findPrimaryMembershipForUser(
    userId: string,
  ): Promise<{ household: HouseholdRecord; role: HouseholdRole } | null> {
    const match = this.memberships.find((m) => {
      if (m.user_id !== userId) return false;
      const hh = this.households.get(m.household_id);
      return Boolean(hh && !hh.deleted_at);
    });
    if (!match) return null;
    const hh = this.households.get(match.household_id)!;
    return { household: { ...hh }, role: match.role };
  }

  async updateUserLogin(
    userId: string,
    displayName: string,
    avatarUrl: string | null,
  ): Promise<CloudUser> {
    const u = this.users.get(userId);
    if (!u) throw new Error("User not found");
    const now = new Date().toISOString();
    u.display_name = displayName;
    u.avatar_url = avatarUrl;
    u.last_login_at = now;
    u.updated_at = now;
    return { ...u };
  }

  async createUserWithNewHousehold(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    platformRole: PlatformRole;
    householdName: string;
    maxMembers: number;
    trialDays: number | null;
    comped: boolean;
  }): Promise<{ user: CloudUser; household: HouseholdRecord; role: HouseholdRole }> {
    const now = new Date().toISOString();
    const user: CloudUser = {
      id: makeId("user"),
      google_sub: params.googleSub,
      email: normalizeEmail(params.email),
      display_name: params.displayName,
      avatar_url: params.avatarUrl,
      platform_role: params.platformRole,
      created_at: now,
      updated_at: now,
      last_login_at: now,
    };
    const household: HouseholdRecord = {
      id: makeId("hh"),
      name: params.householdName,
      storage_mode: "privacy_vault",
      plan_code: params.comped ? "comped" : "beta_trial",
      subscription_status: params.comped ? "comped" : "trialing",
      trial_ends_at:
        params.comped || params.trialDays === null
          ? null
          : new Date(Date.now() + params.trialDays * 86_400_000).toISOString(),
      stripe_customer_id: null,
      stripe_subscription_id: null,
      max_members: params.maxMembers,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.users.set(user.id, user);
    this.households.set(household.id, household);
    this.memberships.push({
      household_id: household.id,
      user_id: user.id,
      role: "admin",
      joined_at: now,
    });
    return { user: { ...user }, household: { ...household }, role: "admin" };
  }

  async createUserInExistingHousehold(params: {
    googleSub: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    householdId: string;
    role: HouseholdRole;
  }): Promise<{ user: CloudUser; household: HouseholdRecord; role: HouseholdRole }> {
    const hh = this.households.get(params.householdId);
    if (!hh || hh.deleted_at) throw new Error("Target household not found");
    const now = new Date().toISOString();
    const user: CloudUser = {
      id: makeId("user"),
      google_sub: params.googleSub,
      email: normalizeEmail(params.email),
      display_name: params.displayName,
      avatar_url: params.avatarUrl,
      platform_role: "user",
      created_at: now,
      updated_at: now,
      last_login_at: now,
    };
    this.users.set(user.id, user);
    this.memberships.push({
      household_id: hh.id,
      user_id: user.id,
      role: params.role,
      joined_at: now,
    });
    return { user: { ...user }, household: { ...hh }, role: params.role };
  }

  async createSession(params: {
    userId: string;
    activeHouseholdId: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<string> {
    const id = makeId("sess");
    this.sessions.set(params.tokenHash, {
      id,
      user_id: params.userId,
      active_household_id: params.activeHouseholdId,
      token_hash: params.tokenHash,
      expires_at: params.expiresAt,
    });
    return id;
  }

  async findSessionByTokenHash(tokenHash: string, nowIso: string): Promise<SessionContext | null> {
    const s = this.sessions.get(tokenHash);
    if (!s || s.expires_at <= nowIso) return null;
    const user = this.users.get(s.user_id);
    const household = this.households.get(s.active_household_id);
    const membership = this.memberships.find(
      (m) => m.household_id === s.active_household_id && m.user_id === s.user_id,
    );
    if (!user || !household || household.deleted_at || !membership) return null;
    return {
      session_id: s.id,
      expires_at: s.expires_at,
      user: { ...user },
      household: { ...household },
      household_role: membership.role,
    };
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async findPendingPlatformInviteByEmail(email: string): Promise<PlatformInviteRecord | null> {
    const target = normalizeEmail(email);
    for (const inv of this.platformInvites.values()) {
      if (inv.email === target && inv.status === "pending") return { ...inv };
    }
    return null;
  }

  async markPlatformInviteAccepted(inviteId: string): Promise<void> {
    const inv = this.platformInvites.get(inviteId);
    if (inv) {
      inv.status = "accepted";
      inv.accepted_at = new Date().toISOString();
    }
  }

  async createPlatformInvite(params: {
    email: string;
    invitedByUserId: string | null;
    trialDays: number;
    comped: boolean;
    note: string;
  }): Promise<PlatformInviteRecord> {
    const email = normalizeEmail(params.email);
    for (const existing of this.platformInvites.values()) {
      if (existing.email === email) {
        existing.invited_by_user_id = params.invitedByUserId;
        existing.trial_days = params.trialDays;
        existing.comped = params.comped;
        existing.note = params.note;
        existing.status = "pending";
        existing.accepted_at = null;
        return { ...existing };
      }
    }
    const rec: PlatformInviteRecord = {
      id: makeId("pinv"),
      email,
      invited_by_user_id: params.invitedByUserId,
      trial_days: params.trialDays,
      comped: params.comped,
      note: params.note,
      status: "pending",
      created_at: new Date().toISOString(),
      accepted_at: null,
    };
    this.platformInvites.set(rec.id, rec);
    return { ...rec };
  }

  async listHouseholdMembers(householdId: string): Promise<HouseholdMemberView[]> {
    return this.memberships
      .filter((m) => m.household_id === householdId)
      .map((m) => {
        const u = this.users.get(m.user_id)!;
        return {
          user_id: u.id,
          email: u.email,
          display_name: u.display_name,
          avatar_url: u.avatar_url,
          role: m.role,
          joined_at: m.joined_at,
        };
      });
  }

  async countHouseholdSeatsUsed(householdId: string, nowIso: string): Promise<number> {
    const members = this.memberships.filter((m) => m.household_id === householdId).length;
    let pending = 0;
    for (const inv of this.householdInvites.values()) {
      if (inv.household_id === householdId && inv.status === "pending" && inv.expires_at > nowIso) {
        pending++;
      }
    }
    return members + pending;
  }

  async findPendingHouseholdInviteByEmail(
    email: string,
    nowIso: string,
  ): Promise<HouseholdInviteRecord | null> {
    const target = normalizeEmail(email);
    for (const inv of this.householdInvites.values()) {
      if (inv.email === target && inv.status === "pending" && inv.expires_at > nowIso) {
        return { ...inv };
      }
    }
    return null;
  }

  async listHouseholdInvites(householdId: string): Promise<HouseholdInviteRecord[]> {
    return Array.from(this.householdInvites.values())
      .filter((i) => i.household_id === householdId)
      .map((i) => ({ ...i }));
  }

  async createHouseholdInvite(params: {
    householdId: string;
    email: string;
    role: HouseholdRole;
    invitedByUserId: string;
    expiresAt: string;
  }): Promise<HouseholdInviteRecord> {
    const email = normalizeEmail(params.email);
    for (const existing of this.householdInvites.values()) {
      if (
        existing.household_id === params.householdId &&
        existing.email === email &&
        existing.status === "pending"
      ) {
        throw new Error("A pending invite already exists for this email");
      }
    }
    const rec: HouseholdInviteRecord = {
      id: makeId("hinv"),
      household_id: params.householdId,
      email,
      role: params.role,
      invited_by_user_id: params.invitedByUserId,
      status: "pending",
      expires_at: params.expiresAt,
      created_at: new Date().toISOString(),
    };
    this.householdInvites.set(rec.id, rec);
    return { ...rec };
  }

  async revokeHouseholdInvite(householdId: string, inviteId: string): Promise<boolean> {
    const inv = this.householdInvites.get(inviteId);
    if (!inv || inv.household_id !== householdId || inv.status !== "pending") return false;
    inv.status = "revoked";
    return true;
  }

  async markHouseholdInviteAccepted(inviteId: string): Promise<void> {
    const inv = this.householdInvites.get(inviteId);
    if (inv) inv.status = "accepted";
  }

  async upsertWaitlistRequest(params: {
    email: string;
    name: string;
    note: string;
  }): Promise<{ record: WaitlistRequestRecord; created: boolean }> {
    const email = normalizeEmail(params.email);
    const existing = this.waitlist.get(email);
    if (existing) {
      if (params.name.trim()) existing.name = params.name.trim();
      if (params.note.trim()) existing.note = params.note.trim();
      return { record: { ...existing }, created: false };
    }
    const rec: WaitlistRequestRecord = {
      id: makeId("wl"),
      email,
      name: params.name.trim(),
      note: params.note.trim(),
      status: "pending",
      created_at: new Date().toISOString(),
      reviewed_at: null,
      reviewed_by_user_id: null,
    };
    this.waitlist.set(email, rec);
    return { record: { ...rec }, created: true };
  }

  async markWaitlistApprovedByEmail(email: string): Promise<void> {
    const rec = this.waitlist.get(normalizeEmail(email));
    if (rec && rec.status === "pending") {
      rec.status = "approved";
      rec.reviewed_at = new Date().toISOString();
    }
  }

  async listWaitlistRequests(): Promise<WaitlistRequestRecord[]> {
    const order: Record<WaitlistStatus, number> = { pending: 0, approved: 1, dismissed: 2 };
    return Array.from(this.waitlist.values())
      .sort((a, b) => order[a.status] - order[b.status] || b.created_at.localeCompare(a.created_at))
      .map((r) => ({ ...r }));
  }

  async updateWaitlistStatus(
    id: string,
    status: WaitlistStatus,
    reviewerUserId: string,
  ): Promise<WaitlistRequestRecord | null> {
    for (const rec of this.waitlist.values()) {
      if (rec.id === id) {
        rec.status = status;
        rec.reviewed_at = new Date().toISOString();
        rec.reviewed_by_user_id = reviewerUserId;
        return { ...rec };
      }
    }
    return null;
  }

  async listPlatformInvites(): Promise<PlatformInviteRecord[]> {
    return Array.from(this.platformInvites.values())
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((r) => ({ ...r }));
  }

  async revokePlatformInvite(id: string): Promise<boolean> {
    const inv = this.platformInvites.get(id);
    if (!inv || inv.status !== "pending") return false;
    inv.status = "revoked";
    return true;
  }

  async listHouseholdsOverview(): Promise<AdminHouseholdOverview[]> {
    return Array.from(this.households.values())
      .filter((h) => !h.deleted_at)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((h) => ({
        household: { ...h },
        entitlement: computeEntitlement(h),
        member_count: this.memberships.filter((m) => m.household_id === h.id).length,
        vault_count: 0,
        primary_vault_device_name: null,
        primary_vault_last_seen_at: null,
        ai_decision_calls_month: 0,
        ai_insights_calls_month: 0,
      }));
  }

  async extendHouseholdTrial(householdId: string, addDays: number): Promise<HouseholdRecord | null> {
    const h = this.households.get(householdId);
    if (!h || h.deleted_at) return null;
    if (h.subscription_status !== "comped" && h.subscription_status !== "active") {
      h.subscription_status = "trialing";
    }
    const baseMs = Math.max(h.trial_ends_at ? Date.parse(h.trial_ends_at) : 0, Date.now());
    h.trial_ends_at = new Date(baseMs + addDays * 86_400_000).toISOString();
    h.updated_at = new Date().toISOString();
    return { ...h };
  }

  async setHouseholdComped(householdId: string, comped: boolean): Promise<HouseholdRecord | null> {
    const h = this.households.get(householdId);
    if (!h || h.deleted_at) return null;
    h.subscription_status = comped ? "comped" : "trialing";
    h.plan_code = comped ? "comped" : "beta_trial";
    h.trial_ends_at = comped
      ? null
      : new Date(Math.max(h.trial_ends_at ? Date.parse(h.trial_ends_at) : 0, Date.now() + 14 * 86_400_000)).toISOString();
    h.updated_at = new Date().toISOString();
    return { ...h };
  }

  async softDeleteHousehold(householdId: string): Promise<boolean> {
    const h = this.households.get(householdId);
    if (!h || h.deleted_at) return false;
    h.deleted_at = new Date().toISOString();
    h.updated_at = h.deleted_at;
    for (const [tokenHash, sess] of this.sessions.entries()) {
      if (sess.active_household_id === householdId) {
        this.sessions.delete(tokenHash);
      }
    }
    for (const inv of this.householdInvites.values()) {
      if (inv.household_id === householdId && inv.status === "pending") {
        inv.status = "revoked";
      }
    }
    return true;
  }
}
