import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { waitForCI } from "./wait-for-ci.mjs";

const sha = "a".repeat(40);
const run = {
  id: 42, head_sha: sha, head_branch: "main", event: "push", path: ".github/workflows/ci.yml",
  run_attempt: 1, status: "completed", conclusion: "success", html_url: "https://example.org/runs/42",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:03:14Z",
};

function watcher(...responses) {
  const lines = [], calls = [];
  let time = 0;
  return {
    lines, calls, log: line => lines.push(line), now: () => time, pause: ms => { time += ms; },
    request(path) {
      calls.push(path);
      const result = responses.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

test("wait silently through indexing, a transient API error and pending checks", async () => {
  const fixture = watcher({ workflow_runs: [] }, new Error("offline"),
    { workflow_runs: [{ ...run, status: "queued" }] }, { ...run, status: "in_progress" }, run);
  await waitForCI(sha, fixture);
  assert.match(fixture.calls[0], new RegExp(`workflows/ci.yml/runs.*event=push&branch=main&head_sha=${sha}`));
  assert.deepEqual(fixture.calls.slice(-2), ["runs/42", "runs/42"]);
  assert.deepEqual(fixture.lines, [`CI aaaaaaaa ${run.html_url}`, "CI success in 3m14s (attempt 1)"]);
});

test("never accept another commit, PR, branch, workflow, or an absent run", async () => {
  for (const wrong of [{ head_sha: "b".repeat(40) }, { event: "pull_request" },
    { head_branch: "next" }, { path: ".github/workflows/release.yml" }]) {
    await assert.rejects(waitForCI(sha, watcher({ workflow_runs: [{ ...run, ...wrong }] })), /Unexpected/);
  }
  await assert.rejects(waitForCI(sha, watcher(...Array(24).fill({ workflow_runs: [] }))), /not found/);
  await assert.rejects(waitForCI(sha, watcher(
    { workflow_runs: [{ ...run, status: "queued" }] }, { ...run, id: 43 })), /Unexpected/);
});

test("report just the failing job and step, never retry, and wait for a requested new attempt", async () => {
  const red = { ...run, conclusion: "failure" };
  const fixture = watcher({ workflow_runs: [red] }, { jobs: [
    { name: "ui", conclusion: "success" },
    { name: "engine", conclusion: "failure", html_url: "job", steps: [
      { name: "test", conclusion: "success" }, { name: "vet", conclusion: "failure" },
    ] },
  ] });
  await assert.rejects(waitForCI(sha, fixture), /Inspect/);
  assert.deepEqual(fixture.calls.slice(1), ["runs/42/jobs?filter=latest"]);
  assert.equal(fixture.lines.at(-1), "engine · vet · job");
  const retry = watcher({ workflow_runs: [red] }, { workflow_runs: [{ ...run, run_attempt: 2 }] });
  await waitForCI(sha, { ...retry, after: 1 });
  assert.match(retry.lines.at(-1), /attempt 2/);
});

test("real Git diffs and Markdown links gate the prose shortcut", t => {
  const temp = mkdtempDisposableSync(join(tmpdir(), "etape-ci-"));
  t.after(() => temp.remove());
  const cwd = join(temp.path, "repo");
  mkdirSync(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  const commit = () => {
    git("add", "-A");
    git("-c", "user.name=CI", "-c", "user.email=ci@example.org", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  function check(base, expected) {
    const output = join(temp.path, `output-${base}`);
    const result = spawnSync("pwsh", ["-NoProfile", "-File", join(import.meta.dirname, "check-docs.ps1"),
      "-CI", "-Base", base], { cwd, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } });
    const prose = existsSync(output) && readFileSync(output, "utf8").trim() === "prose=true";
    assert.equal(result.status === 0, expected !== "error", result.stderr || result.stdout);
    assert.equal(prose, expected === "prose");
  }
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  mkdirSync(join(cwd, "docs"));
  write("main.go", "package main\n");
  write("README.md", "# Hello\n");
  const initial = commit();
  write("docs/guide.md", "[Home](../README.md#hello)\n");
  const guide = commit();
  check(initial, "prose");
  check(sha, "full");
  write("README.md", "# Changed\n");
  const movedHeading = commit();
  check(guide, "error");
  write("docs/guide.md", "[Home](../README.md#changed)  \t\n");
  const whitespace = commit();
  check(movedHeading, "error");
  git("mv", "main.go", "docs/example.md");
  const renamed = commit();
  check(whitespace, "full");
  write("unknown.md", "unknown\n");
  const unknown = commit();
  check(renamed, "full");
  write("main.go", "package main\n");
  write("docs/guide.md", "[Home](../README.md#changed)\n");
  commit();
  check(unknown, "full");
});
