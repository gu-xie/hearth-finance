#!/usr/bin/env node
/**
 * Hearth Finance — Release Version Resolver & Manifest Updater
 *
 * Pure Node 22+ ESM script (zero npm dependencies).
 *
 * Usage:
 *   node scripts/release-version.mjs [--bump auto|none|patch|minor|major] [--github-output <path>] [--dry-run] [--root <dir>]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(__dirname, "..");

export const VALID_BUMPS = new Set(["auto", "none", "patch", "minor", "major"]);

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BREAKING_HEADER_RE = /^[a-zA-Z0-9_-]+(?:\([^)]*\))?!:/;
const BREAKING_BODY_RE = /^BREAKING[ -]CHANGE:/m;
const FEAT_HEADER_RE = /^feat(?:\([^)]*\))?:/;

/**
 * Parses a strict X.Y.Z semantic version string.
 * @param {string} versionStr
 * @returns {{ major: number, minor: number, patch: number }}
 */
export function parseSemver(versionStr) {
  if (typeof versionStr !== "string") {
    throw new Error(`Invalid semantic version: ${String(versionStr)}`);
  }
  const match = SEMVER_RE.exec(versionStr.trim());
  if (!match) {
    throw new Error(`Invalid semantic version "${versionStr}": expected MAJOR.MINOR.PATCH`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * Formats a parsed semver object as MAJOR.MINOR.PATCH.
 * @param {{ major: number, minor: number, patch: number }} parsed
 * @returns {string}
 */
export function formatSemver({ major, minor, patch }) {
  return `${major}.${minor}.${patch}`;
}

/**
 * Applies a semver bump ("patch" | "minor" | "major" | "none") to a version string.
 * @param {string} versionStr
 * @param {"none" | "patch" | "minor" | "major"} bump
 * @returns {string}
 */
export function bumpSemver(versionStr, bump) {
  const { major, minor, patch } = parseSemver(versionStr);
  switch (bump) {
    case "none":
      return formatSemver({ major, minor, patch });
    case "patch":
      return formatSemver({ major, minor, patch: patch + 1 });
    case "minor":
      return formatSemver({ major, minor: minor + 1, patch: 0 });
    case "major":
      return formatSemver({ major: major + 1, minor: 0, patch: 0 });
    default:
      throw new Error(`Unsupported semver bump: "${bump}"`);
  }
}

/**
 * Determines the semver bump level from Conventional Commit messages.
 * Breaking change (`!:` or `BREAKING CHANGE:`) -> major
 * Feature (`feat:` / `feat(scope):`) -> minor
 * Anything else -> patch
 *
 * @param {string[]} commits
 * @returns {"major" | "minor" | "patch"}
 */
export function detectBumpFromCommits(commits) {
  let bump = "patch";
  for (const rawCommit of commits) {
    const text = String(rawCommit ?? "").trim();
    if (!text) continue;
    const firstLine = text.split(/\r?\n/, 1)[0].trim();
    if (BREAKING_HEADER_RE.test(firstLine) || BREAKING_BODY_RE.test(text)) {
      return "major";
    }
    if (FEAT_HEADER_RE.test(firstLine)) {
      bump = "minor";
    }
  }
  return bump;
}

/**
 * Reads `[workspace.package] version = "..."` from Cargo.toml contents.
 * @param {string} cargoTomlContent
 * @returns {string}
 */
export function readCargoWorkspaceVersion(cargoTomlContent) {
  const lines = cargoTomlContent.split(/\r?\n/);
  let inWorkspacePackage = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      inWorkspacePackage = trimmed === "[workspace.package]";
      continue;
    }
    if (inWorkspacePackage) {
      const match = /^\s*version\s*=\s*"([^"]+)"/.exec(line);
      if (match) {
        parseSemver(match[1]);
        return match[1];
      }
    }
  }

  throw new Error("Could not find [workspace.package] version in Cargo.toml");
}

/**
 * Updates `[workspace.package] version = "..."` in Cargo.toml contents without
 * altering any other sections or formatting.
 * @param {string} cargoTomlContent
 * @param {string} nextVersion
 * @returns {string}
 */
export function updateCargoWorkspaceVersion(cargoTomlContent, nextVersion) {
  parseSemver(nextVersion);
  const eol = cargoTomlContent.includes("\r\n") ? "\r\n" : "\n";
  const lines = cargoTomlContent.split(/\r?\n/);
  let inWorkspacePackage = false;
  let replaced = false;

  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      inWorkspacePackage = trimmed === "[workspace.package]";
      return line;
    }
    if (inWorkspacePackage && !replaced && /^\s*version\s*=\s*"([^"]+)"/.test(line)) {
      replaced = true;
      return line.replace(/^(\s*version\s*=\s*")([^"]+)(")/, `$1${nextVersion}$3`);
    }
    return line;
  });

  if (!replaced) {
    throw new Error("Could not find [workspace.package] version in Cargo.toml to update");
  }

  return updated.join(eol);
}

/**
 * Updates top-level `"version"` in package.json contents.
 * @param {string} packageJsonContent
 * @param {string} nextVersion
 * @returns {string}
 */
export function updatePackageJsonVersion(packageJsonContent, nextVersion) {
  parseSemver(nextVersion);
  const parsed = JSON.parse(packageJsonContent);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid package.json: expected a JSON object");
  }
  parsed.version = nextVersion;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/**
 * Pure release version resolution logic.
 *
 * Rules:
 * - If `v<currentVersion>` does not exist yet AND bump is "auto" or "none":
 *   selects `<currentVersion>` (`v<currentVersion>`) with `bumped = false`.
 * - Otherwise computes the next semver via Conventional Commits (for "auto") or
 *   explicit bump ("patch" / "minor" / "major"), or keeps `<currentVersion>` for "none".
 * - Rejects if the resolved target tag already exists in `existingTags`.
 *
 * @param {{
 *   currentVersion: string,
 *   existingTags: string[],
 *   bump: string,
 *   commitsSinceLatestTag?: string[],
 * }} opts
 * @returns {{ version: string, tag: string, bumped: boolean, bumpReason: string }}
 */
export function resolveReleaseVersion({
  currentVersion,
  existingTags,
  bump = "auto",
  commitsSinceLatestTag = [],
}) {
  if (!VALID_BUMPS.has(bump)) {
    throw new Error(
      `Invalid --bump value "${bump}". Expected one of: ${Array.from(VALID_BUMPS).join(", ")}`,
    );
  }
  parseSemver(currentVersion);

  const tagSet = new Set(existingTags.map((t) => t.trim()).filter(Boolean));
  const currentTag = `v${currentVersion}`;

  if (!tagSet.has(currentTag) && (bump === "auto" || bump === "none")) {
    return {
      version: currentVersion,
      tag: currentTag,
      bumped: false,
      bumpReason: "initial-untagged",
    };
  }

  if (bump === "none") {
    throw new Error(`Release tag ${currentTag} already exists; choose patch, minor, major, or auto`);
  }

  const effectiveBump =
    bump === "auto" ? detectBumpFromCommits(commitsSinceLatestTag) : bump;
  const nextVersion = bumpSemver(currentVersion, effectiveBump);
  const nextTag = `v${nextVersion}`;

  if (tagSet.has(nextTag)) {
    throw new Error(
      `Target release tag ${nextTag} already exists (current Cargo.toml version is ${currentVersion})`,
    );
  }

  return {
    version: nextVersion,
    tag: nextTag,
    bumped: nextVersion !== currentVersion,
    bumpReason: effectiveBump,
  };
}

/**
 * Lists existing `v*` git tags sorted by semver descending.
 * @param {string} cwd
 * @returns {string[]}
 */
export function listVersionTags(cwd) {
  const stdout = execFileSync("git", ["tag", "-l", "v*", "--sort=-v:refname"], {
    cwd,
    encoding: "utf8",
  });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Reads commit messages (subject + body) since `latestTag` (or full history if null).
 * @param {string | null} latestTag
 * @param {string} cwd
 * @returns {string[]}
 */
export function getCommitsSinceTag(latestTag, cwd) {
  const args = ["log"];
  if (latestTag) {
    args.push(`${latestTag}..HEAD`);
  }
  args.push("--format=%s%n%b%x1e");
  const stdout = execFileSync("git", args, {
    cwd,
    encoding: "utf8",
  });
  return stdout
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Runs the full release version calculation, optional manifest updates, and
 * optional GitHub Actions output writing.
 *
 * @param {{
 *   rootDir?: string,
 *   bump?: string,
 *   dryRun?: boolean,
 *   githubOutput?: string | null,
 * }} opts
 */
export function runReleaseVersion({
  rootDir = DEFAULT_ROOT_DIR,
  bump = "auto",
  dryRun = false,
  githubOutput = null,
} = {}) {
  const cargoTomlPath = path.join(rootDir, "Cargo.toml");
  const packageJsonPath = path.join(rootDir, "package.json");

  const cargoTomlContent = fs.readFileSync(cargoTomlPath, "utf8");
  const currentVersion = readCargoWorkspaceVersion(cargoTomlContent);

  const existingTags = listVersionTags(rootDir);
  const latestTag = existingTags[0] ?? null;
  const currentTag = `v${currentVersion}`;

  let commitsSinceLatestTag = [];
  if (bump === "auto" && existingTags.includes(currentTag)) {
    commitsSinceLatestTag = getCommitsSinceTag(latestTag, rootDir);
  }

  const result = resolveReleaseVersion({
    currentVersion,
    existingTags,
    bump,
    commitsSinceLatestTag,
  });

  if (result.bumped && !dryRun) {
    const nextCargoToml = updateCargoWorkspaceVersion(cargoTomlContent, result.version);
    fs.writeFileSync(cargoTomlPath, nextCargoToml, "utf8");

    const packageJsonContent = fs.readFileSync(packageJsonPath, "utf8");
    const nextPackageJson = updatePackageJsonVersion(packageJsonContent, result.version);
    fs.writeFileSync(packageJsonPath, nextPackageJson, "utf8");
  }

  if (githubOutput) {
    const outputLines = [
      `version=${result.version}`,
      `tag=${result.tag}`,
      `bumped=${result.bumped}`,
      "",
    ].join("\n");
    fs.appendFileSync(githubOutput, outputLines, "utf8");
  }

  return result;
}

/**
 * Parses CLI arguments.
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  let bump = "auto";
  let dryRun = false;
  let githubOutput = null;
  let rootDir = DEFAULT_ROOT_DIR;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--bump") {
      bump = argv[++i];
      if (!bump) throw new Error("Missing value for --bump");
    } else if (arg.startsWith("--bump=")) {
      bump = arg.slice("--bump=".length);
    } else if (arg === "--github-output") {
      githubOutput = argv[++i];
      if (!githubOutput) throw new Error("Missing value for --github-output");
    } else if (arg.startsWith("--github-output=")) {
      githubOutput = arg.slice("--github-output=".length);
    } else if (arg === "--root") {
      rootDir = path.resolve(argv[++i] ?? "");
      if (!rootDir) throw new Error("Missing value for --root");
    } else if (arg.startsWith("--root=")) {
      rootDir = path.resolve(arg.slice("--root=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { bump, dryRun, githubOutput, rootDir, help };
}

function main() {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.help) {
      console.log(
        "Usage: node scripts/release-version.mjs [--bump auto|none|patch|minor|major] [--github-output <path>] [--dry-run] [--root <dir>]",
      );
      process.exit(0);
    }
    const result = runReleaseVersion(args);
    console.log(`version=${result.version}`);
    console.log(`tag=${result.tag}`);
    console.log(`bumped=${result.bumped}`);
  } catch (err) {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
