import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const guardSource = readFileSync(new URL("../scripts/push-main-safe.sh", import.meta.url), "utf8");
const workflowSource = readFileSync(new URL("../DEPLOY_WORKFLOW.md", import.meta.url), "utf8");

describe("production release safety contract", () => {
  it("reads the live remote branch instead of trusting a remote-tracking ref", () => {
    expect(guardSource).toContain('git ls-remote --heads "$REMOTE" "refs/heads/$TARGET_BRANCH"');
    expect(guardSource).toContain('[[ "$LIVE_SHA" == "$EXPECTED_LIVE_SHA" ]]');
    expect(guardSource).toContain('git fetch "$REMOTE" "refs/heads/$TARGET_BRANCH:refs/remotes/$REMOTE/$TARGET_BRANCH"');
    expect(guardSource).toContain('[[ "$TRACKED_SHA" == "$LIVE_SHA" ]]');
    expect(workflowSource).toContain("git ls-remote origin refs/heads/main");
    expect(workflowSource).toContain("potentially stale remote-tracking ref");
  });

  it("refuses dirty, stale, divergent, or unprotected production releases", () => {
    expect(guardSource).toContain('git status --porcelain');
    expect(guardSource).toContain('git merge-base --is-ancestor "$LIVE_SHA" "$LOCAL_SHA"');
    expect(guardSource).toContain('branches/$TARGET_BRANCH/protection');
    expect(guardSource).toContain("true\\ttrue\\tfalse\\tfalse");
    expect(guardSource).not.toContain("push --force");
    expect(guardSource).not.toContain("push -f");
  });

  it("refuses merge commits ahead of live main, in dry runs too, before any tag is made (GH006, 2026-12-25)", () => {
    const check = 'MERGE_COMMITS="$(git rev-list --merges "$LIVE_SHA..$LOCAL_SHA")"';
    expect(guardSource).toContain(check);
    expect(guardSource).toContain('[[ -z "$MERGE_COMMITS" ]] || fail');
    expect(guardSource.indexOf(check)).toBeLessThan(guardSource.indexOf('if [[ "$DRY_RUN" == "1" ]]'));
    expect(guardSource.indexOf(check)).toBeLessThan(guardSource.indexOf('git tag -a "$ROLLBACK_TAG"'));
  });

  it("the merge-commit check finds a merge commit and passes a linear branch (real git, throwaway repo)", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-merge-check-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
    try {
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "live main");
      const live = git("rev-parse", "HEAD");
      git("checkout", "-q", "-b", "linear");
      git("commit", "-q", "--allow-empty", "-m", "change");
      expect(git("rev-list", "--merges", `${live}..HEAD`)).toBe("");
      git("checkout", "-q", "-b", "side", live);
      git("commit", "-q", "--allow-empty", "-m", "side");
      git("checkout", "-q", "linear");
      git("merge", "-q", "--no-ff", "--no-edit", "side");
      const merge = git("rev-parse", "HEAD");
      expect(git("rev-list", "--merges", `${live}..HEAD`)).toBe(merge);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates and pushes a unique rollback tag before advancing main", () => {
    expect(guardSource).toContain('ROLLBACK_TAG="${2:-}"');
    expect(guardSource).toContain('git tag -a "$ROLLBACK_TAG" "$LIVE_SHA"');
    expect(guardSource).toContain('git push "$REMOTE" "refs/tags/$ROLLBACK_TAG"');
    expect(guardSource).toContain('git push "$REMOTE" "HEAD:refs/heads/$TARGET_BRANCH"');
    expect(guardSource.indexOf('refs/tags/$ROLLBACK_TAG')).toBeLessThan(
      guardSource.indexOf('HEAD:refs/heads/$TARGET_BRANCH'),
    );
  });
});
