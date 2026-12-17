import React, { useCallback, useEffect, useState } from "react";
import { api } from "../../contracts/api";
import type {
  AdminHouseholdOverview,
  AdminPlatformInvite,
  AdminWaitlistEntry,
} from "../../contracts/types";
import { useApp } from "../../state/AppContext";
import { Icon } from "../shared/Icon";

export const AdminPage: React.FC = () => {
  const { currentUser, pushToast } = useApp();
  const isSuperadmin = currentUser?.platform_role === "superadmin";

  const [waitlist, setWaitlist] = useState<AdminWaitlistEntry[]>([]);
  const [invites, setInvites] = useState<AdminPlatformInvite[]>([]);
  const [households, setHouseholds] = useState<AdminHouseholdOverview[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteTrialDays, setInviteTrialDays] = useState("14");
  const [inviteComped, setInviteComped] = useState(false);
  const [inviteNote, setInviteNote] = useState("");
  const [lastInviteMessage, setLastInviteMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (!isSuperadmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [wl, inv, hh] = await Promise.all([
        api.getAdminWaitlist(),
        api.getAdminInvites(),
        api.getAdminHouseholds(),
      ]);
      setWaitlist(wl);
      setInvites(inv);
      setHouseholds(hh);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to load admin console");
    } finally {
      setLoading(false);
    }
  }, [isSuperadmin, pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!isSuperadmin) {
    return (
      <div className="card" style={{ padding: 24 }}>
        <h2 className="card-title">Superadmin Access Required</h2>
        <p style={{ color: "var(--text-muted)", fontSize: 13, marginTop: 8 }}>
          Only platform superadmins can manage invite-only access and household trials.
        </p>
      </div>
    );
  }

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setBusy(true);
    try {
      const res = await api.createAdminInvite({
        email: inviteEmail.trim(),
        trial_days: Math.max(1, Number(inviteTrialDays) || 14),
        comped: inviteComped,
        note: inviteNote.trim(),
      });
      setLastInviteMessage(res.invite_message);
      setInviteEmail("");
      setInviteNote("");
      pushToast(`Whitelisted ${res.invite.email}`);
      await loadAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to create invite");
    } finally {
      setBusy(false);
    }
  };

  const handleApproveWaitlist = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.approveAdminWaitlist(id);
      setLastInviteMessage(res.invite_message);
      pushToast(`Approved ${res.invite.email}`);
      await loadAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to approve waitlist entry");
    } finally {
      setBusy(false);
    }
  };

  const handleDismissWaitlist = async (id: string) => {
    setBusy(true);
    try {
      await api.dismissAdminWaitlist(id);
      pushToast("Waitlist request dismissed");
      await loadAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to dismiss waitlist entry");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeInvite = async (id: string) => {
    setBusy(true);
    try {
      await api.revokeAdminInvite(id);
      pushToast("Invite revoked");
      await loadAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to revoke invite");
    } finally {
      setBusy(false);
    }
  };

  const handleExtendTrial = async (id: string, days: number) => {
    setBusy(true);
    try {
      await api.extendHouseholdTrial(id, days);
      pushToast(`Extended trial by ${days} days`);
      await loadAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to extend trial");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleComped = async (id: string, nextComped: boolean) => {
    setBusy(true);
    try {
      await api.setHouseholdComped(id, nextComped);
      pushToast(nextComped ? "Household marked lifetime comped" : "Household switched to trial");
      await loadAll();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update comped status");
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!lastInviteMessage) return;
    try {
      await navigator.clipboard.writeText(lastInviteMessage);
      pushToast("Invite message copied");
    } catch {
      pushToast("Select and copy the invite message manually");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {lastInviteMessage && (
        <div className="card" role="status" style={{ padding: 14, borderColor: "var(--green)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <div>
              <div className="section-label">Copyable Invite Message</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>{lastInviteMessage}</div>
            </div>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleCopyInvite()}>
              Copy
            </button>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 className="card-title">Whitelist New User</h2>
          <span className="badge badge-local">
            <Icon name="shield" size={11} />
            Invite-Only Mode
          </span>
        </div>
        <form
          onSubmit={(e) => void handleCreateInvite(e)}
          style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "flex-end" }}
        >
          <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 220px" }}>
            <span className="section-label">Google Email</span>
            <input
              type="email"
              className="input"
              placeholder="founder@gmail.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              required
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, width: 100 }}>
            <span className="section-label">Trial Days</span>
            <input
              type="number"
              className="input"
              min={1}
              max={365}
              value={inviteTrialDays}
              onChange={(e) => setInviteTrialDays(e.target.value)}
              disabled={inviteComped}
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 180px" }}>
            <span className="section-label">Note</span>
            <input
              type="text"
              className="input"
              placeholder="Beta cohort 1"
              value={inviteNote}
              onChange={(e) => setInviteNote(e.target.value)}
            />
          </label>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, paddingBottom: 8 }}>
            <input
              type="checkbox"
              checked={inviteComped}
              onChange={(e) => setInviteComped(e.target.checked)}
            />
            Comped (Lifetime Free)
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Add to Whitelist
          </button>
        </form>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <h2 className="card-title" style={{ marginBottom: 12 }}>
          Waitlist Queue ({waitlist.filter((w) => w.status === "pending").length} pending)
        </h2>
        {loading ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>Loading waitlist...</div>
        ) : waitlist.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>No waitlist requests yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {waitlist.map((entry) => (
              <div
                key={entry.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--surface-2)",
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    {entry.email} {entry.name ? `· ${entry.name}` : ""}
                  </div>
                  {entry.note && (
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{entry.note}</div>
                  )}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="badge">{entry.status}</span>
                  {entry.status === "pending" && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => void handleApproveWaitlist(entry.id)}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={busy}
                        onClick={() => void handleDismissWaitlist(entry.id)}
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 16 }}>
        <h2 className="card-title" style={{ marginBottom: 12 }}>
          Allowlist Invites ({invites.length})
        </h2>
        {invites.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>No allowlist invites yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {invites.map((inv) => (
              <div
                key={inv.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "var(--surface-2)",
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{inv.email}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {inv.comped ? "Comped (Lifetime)" : `${inv.trial_days}-day trial`}
                    {inv.note ? ` · ${inv.note}` : ""}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="badge">{inv.status}</span>
                  {inv.status === "pending" && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={() => void handleRevokeInvite(inv.id)}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 16 }}>
        <h2 className="card-title" style={{ marginBottom: 12 }}>
          Households ({households.length})
        </h2>
        {households.length === 0 ? (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>No households created yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {households.map((item) => {
              const isComped = item.household.subscription_status === "comped";
              return (
                <div
                  key={item.household.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 12,
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--surface-2)",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{item.household.name}</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {item.member_count}/{item.household.max_members} members ·{" "}
                      {item.household.storage_mode} · {item.entitlement.status}
                      {item.entitlement.days_remaining !== null
                        ? ` (${item.entitlement.days_remaining}d left)`
                        : ""}
                      {item.primary_vault_device_name
                        ? ` · Vault: ${item.primary_vault_device_name}`
                        : " · No vault paired"}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void handleExtendTrial(item.household.id, 14)}
                    >
                      +14d Trial
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={busy}
                      onClick={() => void handleToggleComped(item.household.id, !isComped)}
                    >
                      {isComped ? "Remove Comp" : "Mark Comped"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
