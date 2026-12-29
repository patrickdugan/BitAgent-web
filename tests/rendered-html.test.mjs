import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { Miniflare, NoOpLog } from "miniflare";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

function originSession(provider = "phantom") {
  const accounts = [{
    environment: "ethereum",
    network: "sepolia",
    address: "0x1111111111111111111111111111111111111111",
    caip2: "eip155:11155111",
    caip10: "eip155:11155111:0x1111111111111111111111111111111111111111"
  }];
  const connectedAt = "2026-08-01T12:00:00.000Z";
  return {
    provider,
    status: "connected",
    accounts,
    connectedAt,
    sessionHash: createHash("sha256").update(canonical({ provider, accounts, connectedAt })).digest("hex")
  };
}

async function withWorker(run) {
  const emitted = (await readdir("dist/server", { recursive: true }))
    .filter((name) => name.endsWith(".js"))
    .map((name) => name.replaceAll("\\", "/"));
  const ordered = ["index.js", ...emitted.filter((name) => name !== "index.js")];
  const worker = new Miniflare({
    modules: ordered.map((modulePath) => ({ type: "ESModule", path: resolve("dist/server", modulePath) })),
    modulesRoot: resolve("dist/server"),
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
    const html = await response.text();
    assert.equal(response.status, 200, html);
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
    assert.match(client, /Connect Phantom/i);
    assert.match(client, /Connect MetaMask/i);
    assert.match(client, /Solana devnet/i);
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
    state = await operation(worker, {
      operation: "connect_origin_wallet",
      workflowId: state.id,
      originWallet: originSession()
    });
    assert.equal(state.originWallet.provider, "phantom");
    assert.equal(state.originWallet.accounts[0].network, "sepolia");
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
    assert.equal(result.state.originWallet.sessionHash, originSession().sessionHash);
  });
});

test("D1 rejects forged or secret-bearing origin wallet sessions", async () => {
  await withWorker(async (worker) => {
    const state = await operation(worker, { operation: "start" });
    const forged = { ...originSession("metamask"), privateKey: "never" };
    const response = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "connect_origin_wallet", workflowId: state.id, originWallet: forged })
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Secret-bearing field/i);
  });
});

test("metadata sanitizes untrusted forwarded headers and sets security headers", async () => {
  await withWorker(async (worker) => {
    const response = await worker.dispatchFetch("https://bitagent.example/", {
      headers: {
        accept: "text/html",
        "x-forwarded-proto": "javascript",
        "x-forwarded-host": "evil.example@bitagent.example/pwn"
      }
    });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.match(html, /https:\/\/bitagent\.openai\.site\/og-near\.png/i);
    assert.doesNotMatch(html, /javascript:|evil\.example/i);
  });
});

test("workflow API enforces origin, JSON content-type, bounded inputs, and state transitions", async () => {
  await withWorker(async (worker) => {
    const crossOrigin = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://attacker.example" },
      body: JSON.stringify({ operation: "start" })
    });
    assert.equal(crossOrigin.status, 403);

    const wrongType = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ operation: "start" })
    });
    assert.equal(wrongType.status, 415);

    const badReferral = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operation: "start",
        referral: { referrerId: { nested: true }, campaignId: "launch" }
      })
    });
    assert.equal(badReferral.status, 400);

    const badGet = await worker.dispatchFetch("https://bitagent.example/api/workflows?id=not-valid");
    assert.equal(badGet.status, 400);
    assert.equal(badGet.headers.get("cache-control"), "no-store");

    let state = await operation(worker, { operation: "start" });
    state = await operation(worker, { operation: "connect", workflowId: state.id });
    state = await operation(worker, { operation: "prepare_deposit", workflowId: state.id });
    state = await operation(worker, { operation: "confirm_deposit", workflowId: state.id, amountSats: "250000" });

    // Oversized Base58 address must fail fast without BigInt CPU exhaustion.
    const hugeBase58 = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operation: "simulate_withdrawal",
        workflowId: state.id,
        amountSats: "50000",
        destinationAddress: "2".repeat(50_000)
      })
    });
    assert.equal(hugeBase58.status, 400);

    // Complete strategy flow and verify replay/downgrade attempts are rejected.
    state = await operation(worker, { operation: "simulate_strategy", workflowId: state.id, amountSats: "100000" });
    state = await operation(worker, { operation: "request_approval", workflowId: state.id });
    const badDecision = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "resolve_approval", workflowId: state.id, decision: "maybe" })
    });
    assert.equal(badDecision.status, 400);

    state = await operation(worker, { operation: "resolve_approval", workflowId: state.id, decision: "approve" });
    state = await operation(worker, { operation: "execute", workflowId: state.id });
    state = await operation(worker, { operation: "verify", workflowId: state.id });
    assert.equal(state.execution.status, "verified");

    const replayVerify = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "verify", workflowId: state.id })
    });
    assert.equal(replayVerify.status, 400);

    const downgradeExecute = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "execute", workflowId: state.id })
    });
    assert.equal(downgradeExecute.status, 400);

    const reRequestApproval = await worker.dispatchFetch("https://bitagent.example/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operation: "request_approval", workflowId: state.id })
    });
    assert.equal(reRequestApproval.status, 400);
  });
});

test("wallet session guard rejects mainnet chainId, NaN expiry, native calldata, and tampered sessions", async () => {
  const { assertApprovedPlan, decimalToHex, publicSession, sha256 } = await import("../app/wallets/session.ts");
  const session = await publicSession("phantom", [{
    environment: "ethereum",
    network: "sepolia",
    address: "0x1111111111111111111111111111111111111111",
    caip2: "eip155:11155111",
    caip10: "eip155:11155111:0x1111111111111111111111111111111111111111"
  }]);

  const makePlan = async (overrides = {}) => {
    const unsigned = {
      version: 1,
      rail: "direct_wallet",
      provider: "phantom",
      environment: "ethereum",
      network: "sepolia",
      chainId: 11155111,
      caip2: "eip155:11155111",
      action: "native_transfer",
      from: "0x1111111111111111111111111111111111111111",
      to: "0x2222222222222222222222222222222222222222",
      valueWei: "1000",
      data: "0x",
      gasLimit: "21000",
      maxFeePerGasWei: "2000000000",
      maxPriorityFeePerGasWei: "1000000000",
      maximumNetworkFeeWei: "42000000000000",
      effects: [{ label: "Send", amount: "1000 wei" }],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: "simulated",
      ...overrides
    };
    const simulationHash = await sha256(unsigned);
    return { ...unsigned, simulationHash };
  };

  const valid = await makePlan();
  await assertApprovedPlan("phantom", session, valid, valid.simulationHash);

  const mainnet = await makePlan({ chainId: 1 });
  await assert.rejects(() => assertApprovedPlan("phantom", session, mainnet, mainnet.simulationHash), /Sepolia/i);

  const nanExpiry = await makePlan({ expiresAt: "not-a-date" });
  await assert.rejects(() => assertApprovedPlan("phantom", session, nanExpiry, nanExpiry.simulationHash), /stale/i);

  const smuggledCalldata = await makePlan({ data: "0x095ea7b3" });
  await assert.rejects(() => assertApprovedPlan("phantom", session, smuggledCalldata, smuggledCalldata.simulationHash), /calldata/i);

  const tamperedSession = { ...session, sessionHash: "0".repeat(64) };
  await assert.rejects(() => assertApprovedPlan("phantom", tamperedSession, valid, valid.simulationHash), /integrity/i);

  assert.throws(() => decimalToHex("-1"), /Invalid unsigned integer/i);
  assert.equal(decimalToHex("255"), "0xff");
});
