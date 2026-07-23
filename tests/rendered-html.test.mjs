import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { Miniflare, NoOpLog } from "miniflare";

async function withWorker(run) {
  const worker = new Miniflare({
    scriptPath: "dist/server/index.js",
    modules: true,
    modulesRoot: "dist/server",
    modulesRules: [
      { type: "ESModule", include: ["**/*.js"], fallthrough: true }
    ],
    compatibilityDate: "2026-05-22",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    d1Persist: false,
    serviceBindings: {
      ASSETS: async () => new Response("Not found", { status: 404 })
    },
    log: new NoOpLog()
  });
  try {
    await run(worker);
  } finally {
    await worker.dispose();
  }
}

async function operation(worker, body) {
  const response = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  assert.equal(response.status, body.operation === "start" ? 201 : 200, JSON.stringify(result));
  return result.state;
}

test("server-renders the BitAgent launch surface and absolute referral metadata", async () => {
  await withWorker(async (worker) => {
    const response = await worker.dispatchFetch(
      "https://bitagent.example/?ref=alice&campaign=launch&workflow=starter_strategy",
      { headers: { accept: "text/html", "x-forwarded-host": "bitagent.example" } }
    );
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<title>BitAgent — Bitcoin to TradeLayer<\/title>/i);
    assert.match(html, /https:\/\/bitagent\.example\/og-near\.png/i);
    assert.match(html, /Restoring BitAgent/i);
    assert.doesNotMatch(html, /codex-preview|Your site is taking shape|react-loading-skeleton/i);

    const clientName = (await readdir("dist/client/assets"))
      .find((name) => name.startsWith("LaunchClient-") && name.endsWith(".js"));
    assert.ok(clientName, "LaunchClient browser bundle was emitted");
    const client = await readFile(`dist/client/assets/${clientName}`, "utf8");
    assert.match(client, /Put Bitcoin to work/i);
    assert.match(client, /without handing over the keys/i);
    assert.match(client, /Simulation-first/i);
    assert.match(client, /NEAR Intents cross-chain entry/i);
    assert.doesNotMatch(client, /codex-preview|Your site is taking shape|react-loading-skeleton/i);
  });
});

test("D1 persists the referral strategy approval, verification, and resume state", async () => {
  await withWorker(async (worker) => {
    let state = await operation(worker, {
      operation: "start",
      referral: {
        referrerId: "alice",
        campaignId: "launch",
        intendedWorkflow: "starter_strategy",
        strategyTemplateId: "starter-v1"
      }
    });
    assert.equal(state.referral.status, "pending");
    state = await operation(worker, { operation: "connect", workflowId: state.id });
    state = await operation(worker, { operation: "prepare_deposit", workflowId: state.id });
    state = await operation(worker, {
      operation: "confirm_deposit",
      workflowId: state.id,
      amountSats: "250000"
    });
    state = await operation(worker, {
      operation: "simulate_strategy",
      workflowId: state.id,
      amountSats: "100000"
    });
    assert.equal(state.simulation.payload, "tl51,2,255s,2zhxk3k,0,1");
    state = await operation(worker, { operation: "request_approval", workflowId: state.id });
    assert.equal(state.approval.status, "pending");
    state = await operation(worker, {
      operation: "resolve_approval",
      workflowId: state.id,
      decision: "approve"
    });
    state = await operation(worker, { operation: "execute", workflowId: state.id });
    assert.equal(state.execution.status, "submitted");
    assert.equal(state.referral.status, "pending");
    state = await operation(worker, { operation: "verify", workflowId: state.id });
    assert.equal(state.execution.status, "verified");
    assert.equal(state.referral.status, "activated");

    const resumed = await worker.dispatchFetch(
      `https://bitagent.example/api/workflows?id=${encodeURIComponent(state.id)}`
    );
    assert.equal(resumed.status, 200);
    const result = await resumed.json();
    assert.equal(result.state.stage, "strategy_verified");
    assert.equal(result.state.wallet.confirmedBalanceSats, "149100");
  });
});
