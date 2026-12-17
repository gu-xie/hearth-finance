import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { setDemoAdapterMode } from "../contracts/api";
import { demoApi } from "../demo/demoApi";

beforeEach(() => {
  setDemoAdapterMode(true);
  demoApi.reset();
  window.location.hash = "";
  try {
    if (typeof window.localStorage?.removeItem === "function") {
      window.localStorage.removeItem("hearth_theme");
    }
  } catch {
    // Ignore restricted storage in test environment
  }
});
