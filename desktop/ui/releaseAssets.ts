import { execFileSync } from "node:child_process";

export function checkReleaseAssets(publicDir: string) {
  // Omitting exclude-standard makes Git include locally ignored artwork as well.
  const extra = execFileSync("git", ["ls-files", "-z", "--others", "--directory", "--", "."], {
    cwd: publicDir,
  });
  if (extra.length) {
    throw new Error("Build Whiteboard releases from a clean checkout. The public directory contains local assets.");
  }
  execFileSync("git", ["diff", "--quiet", "HEAD", "--", "."], { cwd: publicDir });
}
