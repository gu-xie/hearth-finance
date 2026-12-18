import assert from "node:assert/strict";
import test from "node:test";
import { classifyChangedFiles } from "./classify-ci-changes.mjs";

test("docs and design mockups skip all build jobs", () => {
  const res = classifyChangedFiles(["README.md", "docs/DESIGN_SYSTEM.md", "design/mockups/vault-ui-mockups.html"]);
  assert.equal(res.docsOnly, true);
  assert.equal(res.runFrontend, false);
  assert.equal(res.runCloud, false);
  assert.equal(res.runRust, false);
  assert.equal(res.runVaultUpdater, false);
  assert.equal(res.runDocker, false);
});

test("frontend-only change skips rust, cloud, vault, and PR docker", () => {
  const res = classifyChangedFiles(["src/ui/dashboard/DashboardPage.tsx", "src/styles/finance.css"]);
  assert.equal(res.runFrontend, true);
  assert.equal(res.runCloud, false);
  assert.equal(res.runRust, false);
  assert.equal(res.runVaultUpdater, false);
  assert.equal(res.runDocker, true);
  assert.equal(res.runDockerOnPr, false);
});

test("cloud-only change runs only cloud worker", () => {
  const res = classifyChangedFiles(["cloud/src/routes/vaults.ts", "cloud/src/__tests__/vaultRelayAndAi.test.ts"]);
  assert.equal(res.runCloud, true);
  assert.equal(res.runFrontend, false);
  assert.equal(res.runRust, false);
  assert.equal(res.runDocker, false);
});

test("vault-agent change runs rust and vault updater without docker or frontend", () => {
  const res = classifyChangedFiles(["crates/vault-agent/src/gui.rs", "crates/vault-agent/assets/ui.html"]);
  assert.equal(res.runRust, true);
  assert.equal(res.runVaultUpdater, true);
  assert.equal(res.runFrontend, false);
  assert.equal(res.runDocker, false);
});

test("server crate change runs rust and main-only docker", () => {
  const res = classifyChangedFiles(["crates/server/src/routes/analytics.rs"]);
  assert.equal(res.runRust, true);
  assert.equal(res.runVaultUpdater, false);
  assert.equal(res.runDocker, true);
  assert.equal(res.runDockerOnPr, false);
});

test("Dockerfile or Cargo.lock change runs docker on PR too", () => {
  assert.equal(classifyChangedFiles(["Dockerfile"]).runDockerOnPr, true);
  const lock = classifyChangedFiles(["Cargo.lock"]);
  assert.equal(lock.runRust, true);
  assert.equal(lock.runVaultUpdater, true);
  assert.equal(lock.runDockerOnPr, true);
});

test("unknown or empty paths conservatively run everything", () => {
  assert.equal(classifyChangedFiles([]).runDockerOnPr, true);
  assert.equal(classifyChangedFiles(["scripts/some-new-script.sh"]).runDockerOnPr, true);
  assert.equal(classifyChangedFiles(["../escape"]).runDockerOnPr, true);
});
