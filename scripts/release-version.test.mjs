import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  bumpSemver,
  detectBumpFromCommits,
  readCargoWorkspaceVersion,
  resolveReleaseVersion,
  runReleaseVersion,
  updateCargoWorkspaceVersion,
  updatePackageJsonVersion,
} from "./release-version.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(__dirname, "release-version.mjs");

function createTempRepo({ version = "0.1.0", initialCommit = "chore: initial commit" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-release-test-"));
  const cargoToml = `[workspace]
resolver = "2"
members = ["crates/server"]

[workspace.package]
version = "${version}"
edition = "2021"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
`;
  const packageJson = `${JSON.stringify(
    {
      name: "hearth-finance",
      private: true,
      version,
    },
    null,
    2,
  )}\n`;

  fs.writeFileSync(path.join(dir, "Cargo.toml"), cargoToml, "utf8");
  fs.writeFileSync(path.join(dir, "package.json"), packageJson, "utf8");

  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "gu-xie"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "122074761+gu-xie@users.noreply.github.com"], {
    cwd: dir,
  });
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", initialCommit], { cwd: dir });

  return dir;
}

describe("release-version helpers", () => {
  it("selects initial untagged v0.1.0 without bumping on auto or none", () => {
    const autoRes = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: [],
      bump: "auto",
      commitsSinceLatestTag: ["feat: lots of features"],
    });
    assert.deepEqual(autoRes, {
      version: "0.1.0",
      tag: "v0.1.0",
      bumped: false,
      bumpReason: "initial-untagged",
    });

    const noneRes = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: [],
      bump: "none",
    });
    assert.deepEqual(noneRes, {
      version: "0.1.0",
      tag: "v0.1.0",
      bumped: false,
      bumpReason: "initial-untagged",
    });
  });

  it("computes auto patch, minor, and major bumps from Conventional Commits", () => {
    const patchRes = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: ["v0.1.0"],
      bump: "auto",
      commitsSinceLatestTag: ["fix(server): handle empty header", "docs: update README"],
    });
    assert.deepEqual(patchRes, {
      version: "0.1.1",
      tag: "v0.1.1",
      bumped: true,
      bumpReason: "patch",
    });

    const minorRes = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: ["v0.1.0"],
      bump: "auto",
      commitsSinceLatestTag: ["fix: small tweak", "feat(ui): add CSV export button"],
    });
    assert.deepEqual(minorRes, {
      version: "0.2.0",
      tag: "v0.2.0",
      bumped: true,
      bumpReason: "minor",
    });

    const majorBangRes = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: ["v0.1.0"],
      bump: "auto",
      commitsSinceLatestTag: ["feat(api)!: change auth endpoint payload"],
    });
    assert.deepEqual(majorBangRes, {
      version: "1.0.0",
      tag: "v1.0.0",
      bumped: true,
      bumpReason: "major",
    });

    const majorFooterRes = resolveReleaseVersion({
      currentVersion: "0.2.3",
      existingTags: ["v0.2.3"],
      bump: "auto",
      commitsSinceLatestTag: [
        "refactor(core): update schema\n\nBREAKING CHANGE: requires fresh migration",
      ],
    });
    assert.deepEqual(majorFooterRes, {
      version: "1.0.0",
      tag: "v1.0.0",
      bumped: true,
      bumpReason: "major",
    });
  });

  it("honors explicit patch, minor, and major bumps", () => {
    assert.equal(bumpSemver("1.2.3", "patch"), "1.2.4");
    assert.equal(bumpSemver("1.2.3", "minor"), "1.3.0");
    assert.equal(bumpSemver("1.2.3", "major"), "2.0.0");

    const explicitMinor = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: [],
      bump: "minor",
    });
    assert.deepEqual(explicitMinor, {
      version: "0.2.0",
      tag: "v0.2.0",
      bumped: true,
      bumpReason: "minor",
    });

    const explicitPatch = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: ["v0.1.0"],
      bump: "patch",
    });
    assert.deepEqual(explicitPatch, {
      version: "0.1.1",
      tag: "v0.1.1",
      bumped: true,
      bumpReason: "patch",
    });

    const explicitMajor = resolveReleaseVersion({
      currentVersion: "0.1.0",
      existingTags: ["v0.1.0"],
      bump: "major",
    });
    assert.deepEqual(explicitMajor, {
      version: "1.0.0",
      tag: "v1.0.0",
      bumped: true,
      bumpReason: "major",
    });
  });

  it("rejects duplicate tags cleanly", () => {
    assert.throws(
      () =>
        resolveReleaseVersion({
          currentVersion: "0.1.0",
          existingTags: ["v0.1.0"],
          bump: "none",
        }),
      /already exists/i,
    );

    assert.throws(
      () =>
        resolveReleaseVersion({
          currentVersion: "0.1.0",
          existingTags: ["v0.1.1", "v0.1.0"],
          bump: "patch",
        }),
      /already exists/i,
    );

    assert.throws(
      () =>
        resolveReleaseVersion({
          currentVersion: "0.1.0",
          existingTags: ["v0.2.0", "v0.1.0"],
          bump: "auto",
          commitsSinceLatestTag: ["feat: new feature"],
        }),
      /already exists/i,
    );
  });

  it("detects commit bumps accurately", () => {
    assert.equal(detectBumpFromCommits([]), "patch");
    assert.equal(detectBumpFromCommits(["chore: tidy up"]), "patch");
    assert.equal(detectBumpFromCommits(["feat: add widget"]), "minor");
    assert.equal(detectBumpFromCommits(["fix!: drop legacy route"]), "major");
    assert.equal(
      detectBumpFromCommits(["feat: normal\n\nBREAKING-CHANGE: dropped field"]),
      "major",
    );
  });

  it("reads and updates only [workspace.package] version in Cargo.toml and package.json", () => {
    const sampleCargo = `[workspace]
members = ["crates/core"]

[workspace.package]
version = "0.1.0"
edition = "2021"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
`;
    assert.equal(readCargoWorkspaceVersion(sampleCargo), "0.1.0");
    const updatedCargo = updateCargoWorkspaceVersion(sampleCargo, "0.2.0");
    assert.equal(readCargoWorkspaceVersion(updatedCargo), "0.2.0");
    assert.match(updatedCargo, /serde = \{ version = "1", features = \["derive"\] \}/);

    const updatedPkg = updatePackageJsonVersion('{\n  "name": "hearth-finance",\n  "version": "0.1.0"\n}\n', "0.2.0");
    assert.equal(JSON.parse(updatedPkg).version, "0.2.0");
  });
});

describe("release-version git + CLI integration", () => {
  it("runs dry-run on initial untagged repo and writes bumped manifests + github-output after tagging", () => {
    const dir = createTempRepo({ version: "0.1.0" });
    try {
      const dryOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, "--bump", "auto", "--dry-run", "--root", dir],
        { encoding: "utf8" },
      );
      assert.match(dryOut, /version=0\.1\.0/);
      assert.match(dryOut, /tag=v0\.1\.0/);
      assert.match(dryOut, /bumped=false/);

      // Tag v0.1.0 and add a feat commit.
      execFileSync("git", ["tag", "-a", "v0.1.0", "-m", "Hearth Finance v0.1.0"], { cwd: dir });
      fs.writeFileSync(path.join(dir, "feature.txt"), "hello\n", "utf8");
      execFileSync("git", ["add", "feature.txt"], { cwd: dir });
      execFileSync("git", ["commit", "-m", "feat(ui): add dark ember accent"], { cwd: dir });

      const ghOutFile = path.join(dir, "github_output.txt");
      const result = runReleaseVersion({
        rootDir: dir,
        bump: "auto",
        dryRun: false,
        githubOutput: ghOutFile,
      });

      assert.equal(result.version, "0.2.0");
      assert.equal(result.tag, "v0.2.0");
      assert.equal(result.bumped, true);

      const updatedCargo = fs.readFileSync(path.join(dir, "Cargo.toml"), "utf8");
      assert.equal(readCargoWorkspaceVersion(updatedCargo), "0.2.0");
      const updatedPkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      assert.equal(updatedPkg.version, "0.2.0");

      const ghOut = fs.readFileSync(ghOutFile, "utf8");
      assert.match(ghOut, /^version=0\.2\.0$/m);
      assert.match(ghOut, /^tag=v0\.2\.0$/m);
      assert.match(ghOut, /^bumped=true$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
