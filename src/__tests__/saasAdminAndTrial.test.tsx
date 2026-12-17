import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { setDemoAdapterMode } from "../contracts/api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SaaS Trial Banners & Superadmin Console", () => {
  afterEach(() => {
    setDemoAdapterMode(true);
    vi.restoreAllMocks();
    window.location.hash = "";
  });

  it("renders read-only expired trial banner with export links and hides Admin Console for regular users", async () => {
    setDemoAdapterMode(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/auth/status")) {
          return jsonResponse({
            edition: "saas",
            auth_mode: "google_oauth",
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: {
              id: "u1",
              email: "alex@example.com",
              display_name: "Alex",
              role: "admin",
              platform_role: "user",
              created_at: "2026-12-01T00:00:00Z",
              updated_at: "2026-12-01T00:00:00Z",
            },
            entitlement: {
              status: "trialing",
              plan_code: "beta_trial",
              is_writable: false,
              is_trial_expired: true,
              trial_ends_at: "2026-12-15T00:00:00Z",
              days_remaining: 0,
              read_only_reason: "Your 14-day free trial has ended.",
            },
          });
        }
        if (url.endsWith("/household/users")) return jsonResponse([]);
        if (url.includes("/transactions")) return jsonResponse([]);
        if (url.endsWith("/sandbox/status")) return jsonResponse({ has_sample_data: false });
        if (url.endsWith("/accounts")) return jsonResponse([]);
        if (url.endsWith("/connections")) return jsonResponse([]);
        if (url.includes("/analytics/")) return jsonResponse([]);
        return jsonResponse({});
      }),
    );

    render(<App initialRoute="dashboard" />);

    const banner = await screen.findByTestId("trial-expired-banner");
    expect(banner.textContent).toContain("Read-Only Mode");
    expect(screen.getByText("Export JSON")).toBeInTheDocument();
    expect(screen.getByText("Export CSV")).toBeInTheDocument();
    expect(screen.queryByText("Admin Console")).not.toBeInTheDocument();
  });

  it("shows Admin Console for superadmin and approves a waitlist entry", async () => {
    setDemoAdapterMode(false);
    let waitlistStatus: "pending" | "approved" = "pending";
    const invites: Array<{
      id: string;
      email: string;
      trial_days: number;
      comped: boolean;
      note: string;
      status: string;
      created_at: string;
      accepted_at: null;
    }> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.endsWith("/auth/status")) {
          return jsonResponse({
            edition: "saas",
            auth_mode: "google_oauth",
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: {
              id: "u-owner",
              email: "owner@hearthmoney.app",
              display_name: "Owner",
              role: "admin",
              platform_role: "superadmin",
              created_at: "2026-12-01T00:00:00Z",
              updated_at: "2026-12-01T00:00:00Z",
            },
            entitlement: {
              status: "comped",
              plan_code: "comped",
              is_writable: true,
              is_trial_expired: false,
              trial_ends_at: null,
              days_remaining: null,
              read_only_reason: null,
            },
          });
        }
        if (url.endsWith("/admin/waitlist")) {
          return jsonResponse([
            {
              id: "wl-1",
              email: "beta@example.com",
              name: "Beta User",
              note: "Monarch import",
              status: waitlistStatus,
              created_at: "2026-12-17T00:00:00Z",
              reviewed_at: null,
            },
          ]);
        }
        if (url.endsWith("/admin/waitlist/wl-1/approve") && method === "POST") {
          waitlistStatus = "approved";
          const invite = {
            id: "pinv-1",
            email: "beta@example.com",
            trial_days: 14,
            comped: false,
            note: "Monarch import",
            status: "pending",
            created_at: "2026-12-17T00:00:00Z",
            accepted_at: null,
          };
          invites.push(invite);
          return jsonResponse({
            waitlist: { id: "wl-1", email: "beta@example.com", status: "approved" },
            invite,
            invite_message:
              "You're invited to Hearth Money! Sign in with Google (beta@example.com) at https://hearthmoney.app",
          });
        }
        if (url.endsWith("/admin/invites")) return jsonResponse(invites);
        if (url.endsWith("/admin/households")) return jsonResponse([]);
        if (url.endsWith("/household/users")) return jsonResponse([]);
        if (url.includes("/transactions")) return jsonResponse([]);
        if (url.endsWith("/sandbox/status")) return jsonResponse({ has_sample_data: false });
        return jsonResponse({});
      }),
    );

    render(<App initialRoute="admin" />);

    expect(await screen.findByText("Admin Console")).toBeInTheDocument();
    expect(await screen.findByText(/beta@example\.com/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(screen.getByText(/You're invited to Hearth Money!/)).toBeInTheDocument();
    });
  });
});
