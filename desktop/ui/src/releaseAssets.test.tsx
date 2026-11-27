// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkReleaseAssets } from "../releaseAssets";

test("release assets must match the tracked public tree, including ignored additions", () => {
  const repo = mkdtempSync(join(tmpdir(), "whiteboard-release-test-"));
  const publicDir = join(repo, "public");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  try {
    mkdirSync(publicDir);
    writeFileSync(join(repo, ".gitignore"), "private-*.svg\n");
    writeFileSync(join(publicDir, "published.svg"), "<svg/>");
    git("init", "--quiet");
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=" + "fixture@users.noreply.github.com", "-c", "commit.gpgsign=false",
      "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "fixture");
    expect(() => checkReleaseAssets(publicDir)).not.toThrow();
    writeFileSync(join(publicDir, "published.svg"), "<svg>local change</svg>");
    expect(() => checkReleaseAssets(publicDir)).toThrow();
    git("add", "public/published.svg");
    expect(() => checkReleaseAssets(publicDir)).toThrow();
    git("restore", "--source=HEAD", "--staged", "--worktree", "public/published.svg");
    writeFileSync(join(publicDir, "private-sentinel.svg"), "<svg/>");
    expect(() => checkReleaseAssets(publicDir)).toThrow(/local assets/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
