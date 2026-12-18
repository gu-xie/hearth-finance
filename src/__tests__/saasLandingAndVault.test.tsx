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

describe("SaaS Landing Page, Legal Pages & Vault Pairing", () => {
  afterEach(() => {
    setDemoAdapterMode(true);
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
    window.location.hash = "";
  });

  it("renders marketing landing page in SaaS mode, shows not_invited banner, and submits waitlist", async () => {
    setDemoAdapterMode(false);
    window.history.replaceState({}, "", "/?auth_error=not_invited&email=new%40example.com");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/status")) {
          return jsonResponse({
            edition: "saas",
            auth_mode: "google_oauth",
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: null,
          });
        }
        if (url.endsWith("/waitlist") && init?.method === "POST") {
          return jsonResponse(
            { ok: true, already_requested: false, email: "new@example.com", status: "pending" },
            201,
          );
        }
        return jsonResponse({});
      }),
    );

    render(<App />);

    const alert = await screen.findByTestId("landing-auth-error");
    expect(alert.textContent).toContain("new@example.com");
    expect(screen.getAllByText("Continue with Google").length).toBeGreaterThan(0);

    expect(screen.getByRole("img", { name: "Household Net Worth 1Y trend chart" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "3M" }));
    expect(screen.getByRole("img", { name: "Household Net Worth 3M trend chart" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Join Waitlist" }));
    await waitFor(() => {
      expect(screen.getByText(/You're on the waitlist!/)).toBeInTheDocument();
    });

    // Navigate to Privacy Policy
    fireEvent.click(screen.getByRole("button", { name: "Privacy Policy" }));
    expect(await screen.findByText(/What Hearth Money Collects/)).toBeInTheDocument();
  });

  it("pre-fills pairing code from hash URL and confirms vault pairing", async () => {
    setDemoAdapterMode(false);
    window.location.hash = "#/vault/pair?code=ABCD-2345";
    let paired = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
              is_writable: true,
              is_trial_expired: false,
              trial_ends_at: "2026-12-31T00:00:00Z",
              days_remaining: 14,
              read_only_reason: null,
            },
          });
        }
        if (url.endsWith("/vaults")) {
          return jsonResponse({
            connected: false,
            vaults: paired
              ? [
                  {
                    id: "v-1",
                    household_id: "hh-1",
                    device_name: "Home Mac Mini",
                    os: "macos",
                    app_version: "0.1.0",
                    is_primary: true,
                    last_seen_at: null,
                    revoked_at: null,
                    created_at: "2026-12-17T00:00:00Z",
                  },
                ]
              : [],
          });
        }
        if (url.endsWith("/vaults/pair/confirm") && init?.method === "POST") {
          paired = true;
          return jsonResponse({
            ok: true,
            vault: {
              id: "v-1",
              household_id: "hh-1",
              device_name: "Home Mac Mini",
              os: "macos",
              app_version: "0.1.0",
              is_primary: true,
              last_seen_at: null,
              revoked_at: null,
              created_at: "2026-12-17T00:00:00Z",
            },
          });
        }
        if (url.endsWith("/household/users")) return jsonResponse([]);
        if (url.includes("/transactions")) return jsonResponse([]);
        if (url.endsWith("/sandbox/status")) return jsonResponse({ has_sample_data: false });
        return jsonResponse({});
      }),
    );

    render(<App />);

    const codeInput = (await screen.findByPlaceholderText("ABCD-2345")) as HTMLInputElement;
    expect(codeInput.value).toBe("ABCD-2345");

    fireEvent.click(screen.getByRole("button", { name: "Confirm & Pair Vault" }));
    await waitFor(() => {
      expect(screen.getByText("Home Mac Mini")).toBeInTheDocument();
    });
  });
});
