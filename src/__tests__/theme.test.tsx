import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { setDemoAdapterMode } from "../contracts/api";

function installMockMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: vi.fn((type: string, cb: (event: MediaQueryListEvent) => void) => {
      if (type === "change") listeners.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: (event: MediaQueryListEvent) => void) => {
      if (type === "change") listeners.delete(cb);
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };

  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => mql),
  );

  return {
    setDark(nextDark: boolean) {
      matches = nextDark;
      const event = { matches: nextDark, media: mql.media } as MediaQueryListEvent;
      act(() => {
        listeners.forEach((cb) => cb(event));
      });
    },
  };
}

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal("localStorage", storage);
  return storage;
}

function stubSaasUnauthenticatedFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/status")) {
        return new Response(
          JSON.stringify({
            edition: "saas",
            auth_mode: "google_oauth",
            setup_required: false,
            vault_locked: false,
            demo_mode: false,
            current_user: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
}

describe("System-aware dark & light mode", () => {
  afterEach(() => {
    setDemoAdapterMode(true);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (typeof window.localStorage?.removeItem === "function") {
      window.localStorage.removeItem("hearth_theme");
    }
    document.documentElement.removeAttribute("data-theme");
  });

  it("follows OS prefers-color-scheme on the landing page and updates live when OS theme changes", async () => {
    setDemoAdapterMode(false);
    installMemoryLocalStorage();
    stubSaasUnauthenticatedFetch();
    const media = installMockMatchMedia(true);

    const { container } = render(<App />);

    await screen.findByText(/Money feels/i);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    const landingRoot = container.querySelector(".landing");
    expect(landingRoot).not.toBeNull();
    expect(landingRoot?.hasAttribute("data-theme")).toBe(false);

    // OS switches to light mode -> website switches to light automatically
    media.setDark(false);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    });

    // OS switches back to dark mode -> website switches back to dark automatically
    media.setDark(true);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });
  });

  it("allows manual toggle on the landing page and resumes system tracking when toggled back", async () => {
    setDemoAdapterMode(false);
    const storage = installMemoryLocalStorage();
    stubSaasUnauthenticatedFetch();
    const media = installMockMatchMedia(false);

    render(<App />);

    await screen.findByText(/Money feels/i);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");

    // Manually switch to dark mode
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });
    expect(storage.getItem("hearth_theme")).toBe("dark");

    // Toggle back to light (matches current OS theme -> returns to system-aware)
    fireEvent.click(screen.getByRole("button", { name: "Switch to light mode" }));
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    });
    expect(storage.getItem("hearth_theme")).toBeNull();

    // Now OS change to dark is followed again
    media.setDark(true);
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });
  });
});
