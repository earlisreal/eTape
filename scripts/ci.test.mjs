import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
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

test("full verification follows only the requested manual run on the same main commit", async () => {
  const manual = { ...run, event: "workflow_dispatch" };
  const fixture = watcher({ ...manual, status: "queued" }, manual);
  await waitForCI(sha, { ...fixture, manualRun: 42 });
  assert.deepEqual(fixture.calls, ["runs/42", "runs/42"]);
  assert.equal(fixture.lines.length, 2);
  for (const wrong of [run, { ...manual, id: 41 }, { ...manual, head_sha: "b".repeat(40) }]) {
    await assert.rejects(waitForCI(sha, { ...watcher(wrong), manualRun: 42 }), /Unexpected/);
  }
  await assert.rejects(waitForCI(sha, { ...watcher(), manualRun: 0 }), /Usage/);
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

test("real Git diffs select only safe CI shortcuts and validate changed guides", t => {
  const temp = mkdtempDisposableSync(join(tmpdir(), "etape-ci-"));
  t.after(() => temp.remove());
  const output = execFileSync("pwsh", ["-NoProfile", "-File", join(import.meta.dirname, "test-ci-scope.ps1"),
    temp.path], { encoding: "utf8" });
  assert.match(output, /Scope checks complete/);
});
