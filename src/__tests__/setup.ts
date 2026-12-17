import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { setDemoAdapterMode } from "../contracts/api";
import { demoApi } from "../demo/demoApi";

beforeEach(() => {
  setDemoAdapterMode(true);
  demoApi.reset();
});
