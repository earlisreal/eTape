import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

function github(path) {
  const json = execFileSync("gh", ["api", `repos/{owner}/{repo}/actions/${path}`], {
    encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(json);
}

// Poll inside this process. Only the link, result and any failed steps go
// to the caller. Never follow a later push or automatically retry a job.
export async function waitForCI(sha, {
  after = 0, manualRun, request = github, log = console.log, pause = sleep, now = Date.now,
} = {}) {
  if (!/^[a-f0-9]{40}$/.test(sha) || !Number.isSafeInteger(after) || after < 0 ||
      (manualRun !== undefined && (!Number.isSafeInteger(manualRun) || manualRun < 1))) {
    throw new Error("Usage: node scripts/wait-for-ci.mjs <full main SHA> [--manual <run ID>] [previous attempt number]");
  }
  const query = `workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1`;
  const expectedEvent = manualRun ? "workflow_dispatch" : "push";
  const start = now();
  let id;
  let errors = 0;
  for (;;) {
    const elapsed = now() - start;
    if (elapsed >= (id ? 15 : 2) * 60_000) {
      throw new Error(`CI for ${sha.slice(0, 8)} ${id ? "is still pending after 15m" : "was not found after 2m"}. Check GitHub before handoff.`);
    }
    // An earlier dispatch of the same commit cannot stand in for this run.
    const target = id ?? manualRun;
    let run;
    try {
      run = target ? request(`runs/${target}`) : request(query).workflow_runs[0];
      errors = 0;
    } catch (error) {
      if (++errors >= 3) throw error;
    }
    if (run) {
      if (run.head_sha !== sha || run.event !== expectedEvent || run.head_branch !== "main" ||
          run.path !== ".github/workflows/ci.yml" || !run.id || (target && run.id !== target)) {
        throw new Error("Unexpected GitHub run. Cannot verify the requested main commit.");
      }
      if (run.run_attempt > after) {
        if (!id) log(`CI ${sha.slice(0, 8)} ${run.html_url}`);
        id = run.id;
        if (run.status === "completed") {
          const seconds = Math.round((Date.parse(run.updated_at) - Date.parse(run.created_at)) / 1000);
          const summary = `CI ${run.conclusion} in ${Math.floor(seconds / 60)}m${seconds % 60}s (attempt ${run.run_attempt})`;
          if (run.conclusion === "success") {
            log(summary);
            return;
          }
          log(summary);
          const { jobs } = request(`runs/${id}/jobs?filter=latest`);
          for (const job of jobs) {
            if (["success", "skipped"].includes(job.conclusion)) continue;
            const steps = job.steps.filter(s => s.conclusion === "failure").map(s => s.name);
            log([job.name, ...steps, job.html_url].join(" · "));
          }
          throw new Error("Inspect the failed checks before retrying.");
        }
      }
    }
    await pause(id ? 15_000 : 5_000);
  }
}

if (import.meta.main ?? import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(3);
  const manual = args[0] === "--manual";
  const manualRun = manual ? Number(args[1]) : undefined;
  const after = Number(args[manual ? 2 : 0] ?? 0);
  waitForCI(process.argv[2], { after, manualRun }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
