import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ApiError, api, isUsingDemoAdapter, setDemoAdapterMode } from "../contracts/api";
import type { User } from "../contracts/types";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeDashboardStubResponses(user: User, path: string): Response | null {
  if (path === "/api/v1/household/users") return jsonResponse([user]);
  if (path.startsWith("/api/v1/transactions")) return jsonResponse([]);
  if (path === "/api/v1/accounts") return jsonResponse([]);
  if (path.startsWith("/api/v1/accounts/net-worth")) return jsonResponse([]);
  if (path === "/api/v1/connections") return jsonResponse([]);
  if (path.startsWith("/api/v1/analytics/cash-flow")) {
    return jsonResponse({
      month: "2026-12",
      income_cents: 0,
      expenses_cents: 0,
      net_savings_cents: 0,
      savings_rate_pct: 0,
      income_sources: [],
      expense_groups: [],
    });
  }
  if (path === "/api/v1/recurring") return jsonResponse([]);
  if (path === "/api/v1/ai/status") {
    return jsonResponse({
      local_only_mode: false,
      decision_profile: {
        id: "off",
        role: "decision",
        name: "Disabled",
        kind: "off",
        endpoint: "",
        host: "127.0.0.1",
        model: "",
        privacy_scope: "on_this_host",
        enabled: false,
        auto_apply_threshold: 0.85,
      },
      insights_profile: {
        id: "mock-insights",
        role: "insights",
        name: "Local Grounded Insights (SQLCipher)",
        kind: "local_grounded",
        endpoint: "http://127.0.0.1:11434/v1",
        host: "127.0.0.1",
        model: "qwen2.5:7b-instruct",
        privacy_scope: "on_this_host",
        enabled: true,
      },
      shadow_profile: null,
    });
  }
  return null;
}

describe("Production Auth & Live Error Handling", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setDemoAdapterMode(true);
  });

  it("renders Setup Wizard when setup_required is true and completes first-admin setup", async () => {
    setDemoAdapterMode(false);

    const adminUser: User = {
      id: "user-admin-1",
      email: "admin@hearth.local",
      display_name: "Jordan Admin",
      role: "admin",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T00:00:00Z",
    };

    let setupDone = false;
    const requestedPaths: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://localhost").pathname + new URL(url, "http://localhost").search;
      requestedPaths.push(path);

      if (path === "/api/v1/auth/status") {
        return jsonResponse({
          setup_required: !setupDone,
          vault_locked: false,
          demo_mode: false,
          current_user: setupDone ? adminUser : null,
        });
      }

      if (path === "/api/v1/auth/setup" && init?.method === "POST") {
        setupDone = true;
        return jsonResponse(adminUser);
      }

      const stub = makeDashboardStubResponses(adminUser, path);
      if (stub) return stub;
      return jsonResponse({ error: `unexpected path ${path}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    await screen.findByRole("heading", { name: "Initialize Household Vault" });
    expect(requestedPaths).toEqual(["/api/v1/auth/status"]);
    expect(requestedPaths).not.toContain("/api/v1/household/users");

    // Client-side validation rejects passwords shorter than 6 characters
    fireEvent.change(screen.getByLabelText("Display Name"), { target: { value: "Jordan Admin" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@hearth.local" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "123" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Admin Account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Password must be at least 6 characters.");
    expect(requestedPaths).not.toContain("/api/v1/auth/setup");

    // Submit valid password
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2-strong" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Admin Account" }));

    await screen.findByText("Welcome to Hearth Money — Get Started");
    expect(isUsingDemoAdapter()).toBe(false);
    expect(requestedPaths).toContain("/api/v1/auth/setup");
    expect(screen.getByRole("button", { name: "Sign Out" })).toBeInTheDocument();
  });

  it("renders Login screen when unauthenticated and surfaces 401 errors without falling back to demoApi", async () => {
    setDemoAdapterMode(false);

    const memberUser: User = {
      id: "user-1",
      email: "member@hearth.local",
      display_name: "Jordan Lee",
      role: "admin",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T00:00:00Z",
    };

    let loggedIn = false;
    const requestedPaths: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://localhost").pathname + new URL(url, "http://localhost").search;
      requestedPaths.push(path);

      if (path === "/api/v1/auth/status") {
        return jsonResponse({
          setup_required: false,
          vault_locked: false,
          demo_mode: false,
          current_user: loggedIn ? memberUser : null,
        });
      }

      if (path === "/api/v1/auth/login" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as { password?: string };
        if (body.password !== "correct-horse-battery") {
          return jsonResponse({ error: "invalid email or password" }, 401);
        }
        loggedIn = true;
        return jsonResponse(memberUser);
      }

      if (path === "/api/v1/auth/logout" && init?.method === "POST") {
        loggedIn = false;
        return jsonResponse({ ok: true });
      }

      const stub = makeDashboardStubResponses(memberUser, path);
      if (stub) return stub;
      return jsonResponse({ error: `unexpected path ${path}` }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    await screen.findByRole("heading", { name: "Sign In" });
    expect(requestedPaths).toEqual(["/api/v1/auth/status"]);
    expect(screen.queryByText("Demo Mode")).not.toBeInTheDocument();

    // Wrong password -> 401 error surfaced inline, demoApi NOT activated
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "member@hearth.local" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong-pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("invalid email or password");
    expect(isUsingDemoAdapter()).toBe(false);
    expect(screen.getByRole("heading", { name: "Sign In" })).toBeInTheDocument();

    // Valid password -> authenticates and loads live Dashboard
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-horse-battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await screen.findByText("Welcome to Hearth Money — Get Started");
    expect(isUsingDemoAdapter()).toBe(false);
    expect(screen.queryByText("Demo Mode")).not.toBeInTheDocument();

    // Sign Out returns cleanly to Login screen
    fireEvent.click(screen.getByRole("button", { name: "Sign Out" }));
    await screen.findByRole("heading", { name: "Sign In" });
  });

  it("propagates ApiError HTTP status and parsed message without switching to demo mode", async () => {
    setDemoAdapterMode(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "database unavailable" }, 500)),
    );

    await expect(api.getAccounts()).rejects.toMatchObject({
      name: "ApiError",
      status: 500,
      message: "database unavailable",
    });
    expect(isUsingDemoAdapter()).toBe(false);

    const err = await api.getAccounts().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
  });

  it("subscribes to /api/v1/events SSE in live mode and refreshes on sync_completed", async () => {
    setDemoAdapterMode(false);

    const listeners = new Map<string, Array<(e: MessageEvent<string>) => void>>();
    const closeMock = vi.fn();

    class MockEventSource {
      url: string;
      withCredentials: boolean;
      constructor(url: string, init?: EventSourceInit) {
        this.url = url;
        this.withCredentials = Boolean(init?.withCredentials);
      }
      addEventListener(type: string, cb: EventListener) {
        const list = listeners.get(type) ?? [];
        list.push(cb as (e: MessageEvent<string>) => void);
        listeners.set(type, list);
      }
      removeEventListener(type: string, cb: EventListener) {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((fn) => fn !== cb),
        );
      }
      close() {
        closeMock();
      }
    }

    vi.stubGlobal("EventSource", MockEventSource as unknown as typeof EventSource);

    const user: User = {
      id: "user-1",
      email: "member@hearth.local",
      display_name: "Jordan Lee",
      role: "admin",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T00:00:00Z",
    };

    let statusCalls = 0;
    let accountsCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        const path = new URL(url, "http://localhost").pathname + new URL(url, "http://localhost").search;
        if (path === "/api/v1/auth/status") {
          statusCalls += 1;
          return jsonResponse({
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: user,
          });
        }
        if (path === "/api/v1/accounts") {
          accountsCalls += 1;
        }
        const stub = makeDashboardStubResponses(user, path);
        if (stub) return stub;
        return jsonResponse({}, 200);
      }),
    );

    const { unmount } = render(<App />);
    await screen.findByText("Welcome to Hearth Money — Get Started");
    const initialStatusCalls = statusCalls;
    const initialAccountsCalls = accountsCalls;

    await waitFor(() => {
      expect(listeners.get("sync_completed")?.length).toBe(1);
    });

    const syncListeners = listeners.get("sync_completed") ?? [];
    act(() => {
      for (const cb of syncListeners) {
        cb(new MessageEvent("sync_completed", { data: JSON.stringify({ added: 2 }) }));
      }
    });

    await waitFor(() => {
      expect(accountsCalls).toBeGreaterThan(initialAccountsCalls);
    });
    // Data SSE events must refresh financial views without re-fetching /auth/status
    expect(statusCalls).toBe(initialStatusCalls);

    unmount();
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("renders connector-specific credential fields and submits matching vault keys", async () => {
    setDemoAdapterMode(false);
    const user: User = {
      id: "user-1",
      email: "admin@hearth.local",
      display_name: "Jordan Lee",
      role: "admin",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T00:00:00Z",
    };

    const postedConnections: Array<{ connector_kind: string; display_name: string; credentials?: Record<string, string> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const path = new URL(url, "http://localhost").pathname;
        if (path === "/api/v1/auth/status") {
          return jsonResponse({
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: user,
          });
        }
        if (path === "/api/v1/connections" && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as {
            connector_kind: string;
            display_name: string;
            credentials?: Record<string, string>;
          };
          postedConnections.push(body);
          return jsonResponse({
            id: "conn-new",
            owner_user_id: user.id,
            connector_kind: body.connector_kind,
            display_name: body.display_name,
            status: "healthy",
            last_sync_at: null,
            last_error: null,
            cursor_json: null,
            config_json: "{}",
            created_at: "2026-12-17T00:00:00Z",
            updated_at: "2026-12-17T00:00:00Z",
          });
        }
        const stub = makeDashboardStubResponses(user, path);
        if (stub) return stub;
        return jsonResponse({}, 200);
      }),
    );

    render(<App initialRoute="accounts" />);
    const addBtn = await screen.findByRole("button", { name: /Add Connection/i });
    fireEvent.click(addBtn);

    // Open Advanced / raw credentials view from the streamlined institution picker
    fireEvent.click(await screen.findByRole("button", { name: /^Advanced$/i }));

    // SimpleFIN -> access_url
    expect(screen.getByLabelText(/SimpleFIN Access URL/i)).toBeInTheDocument();

    // Switch to Teller -> access_token, cert_pem, key_pem
    fireEvent.change(screen.getByLabelText(/Connector Type/i), { target: { value: "teller" } });
    expect(screen.getByLabelText(/Teller Access Token/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Client Certificate \(cert_pem\)/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Private Key \(key_pem\)/i)).toBeInTheDocument();

    // Switch to Plaid -> client_id, secret, access_token
    fireEvent.change(screen.getByLabelText(/Connector Type/i), { target: { value: "plaid" } });
    fireEvent.change(screen.getByLabelText(/Connection Name/i), { target: { value: "Plaid Vanguard" } });
    fireEvent.change(screen.getByLabelText(/Plaid Client ID/i), { target: { value: "cid-123" } });
    fireEvent.change(screen.getByLabelText(/Plaid Secret/i), { target: { value: "sec-456" } });
    fireEvent.change(screen.getByLabelText(/Plaid Access Token/i), { target: { value: "tok-789" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Read-Only Connection/i }));

    await waitFor(() => {
      expect(postedConnections).toHaveLength(1);
    });
    expect(postedConnections[0]).toEqual({
      connector_kind: "plaid",
      display_name: "Plaid Vanguard",
      credentials: {
        client_id: "cid-123",
        secret: "sec-456",
        access_token: "tok-789",
      },
    });
  });

  it("renders Settings admin forms, data export links, and clears secret inputs on save", async () => {
    setDemoAdapterMode(false);
    const adminUser: User = {
      id: "user-1",
      email: "admin@hearth.local",
      display_name: "Jordan Lee",
      role: "admin",
      created_at: "2026-12-17T00:00:00Z",
      updated_at: "2026-12-17T00:00:00Z",
    };

    const aiPatches: Array<Record<string, unknown>> = [];
    const newMembers: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const path = new URL(url, "http://localhost").pathname;
        if (path === "/api/v1/auth/status") {
          return jsonResponse({
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: adminUser,
          });
        }
        if (path === "/api/v1/privacy/network-log") return jsonResponse([]);
        if (path === "/api/v1/ai/config" && init?.method === "PATCH") {
          aiPatches.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return makeDashboardStubResponses(adminUser, "/api/v1/ai/status")!;
        }
        if (path === "/api/v1/household/users" && init?.method === "POST") {
          const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
          newMembers.push(payload);
          return jsonResponse({
            id: "user-2",
            email: payload.email,
            display_name: payload.display_name,
            role: payload.role,
            created_at: "2026-12-17T00:00:00Z",
            updated_at: "2026-12-17T00:00:00Z",
          });
        }
        const stub = makeDashboardStubResponses(adminUser, path);
        if (stub) return stub;
        return jsonResponse({}, 200);
      }),
    );

    render(<App initialRoute="settings" />);
    await screen.findByText("AI Provider Configuration");

    // Verify AI Provider Configuration PATCH clears API key inputs
    const insKeyInput = screen.getByLabelText(/Insights API Key/i) as HTMLInputElement;
    expect(insKeyInput).toHaveAttribute("type", "password");
    expect(insKeyInput.value).toBe("");
    fireEvent.change(insKeyInput, { target: { value: "sk-secret-key" } });
    fireEvent.click(screen.getByRole("button", { name: /Save AI Configuration/i }));

    await waitFor(() => {
      expect(aiPatches).toHaveLength(1);
    });
    expect(aiPatches[0].insights_api_key).toBe("sk-secret-key");
    expect(insKeyInput.value).toBe("");

    // Switch to Data & Export tab and verify Data Export links
    fireEvent.click(screen.getByRole("tab", { name: /Data & Export/i }));
    expect(screen.getByRole("link", { name: /Export JSON/i })).toHaveAttribute("href", "/api/v1/export/json");
    expect(screen.getByRole("link", { name: /Export CSV/i })).toHaveAttribute("href", "/api/v1/export/csv");

    // Switch to Household tab and verify Add Household Member form
    fireEvent.click(screen.getByRole("tab", { name: /Household/i }));
    const nameInputs = screen.getAllByLabelText("Display Name");
    fireEvent.change(nameInputs[nameInputs.length - 1], { target: { value: "Taylor Morgan" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "taylor@hearth.local" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secure-pass-99" } });
    fireEvent.click(screen.getByRole("button", { name: /Add Member/i }));

    await waitFor(() => {
      expect(newMembers).toHaveLength(1);
    });
    expect(newMembers[0]).toEqual({
      display_name: "Taylor Morgan",
      email: "taylor@hearth.local",
      role: "member",
      password: "secure-pass-99",
    });
  });
});
