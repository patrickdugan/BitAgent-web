import { env } from "cloudflare:workers";

export type WebWorkflow = {
  id: string;
  stage: string;
  currentIntent: "deposit_bitcoin" | "starter_strategy" | "withdraw_bitcoin";
  wallet: {
    connected: boolean;
    address?: string;
    confirmedBalanceSats: string;
  };
  originWallet?: {
    provider: "phantom" | "metamask";
    status: "connected";
    accounts: Array<{
      environment: "ethereum" | "solana";
      network: "sepolia" | "devnet";
      address: string;
      caip2: "eip155:11155111" | "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
      caip10: string;
    }>;
    connectedAt: string;
    sessionHash: string;
  };
  deposit: {
    status: "not_started" | "awaiting" | "confirmed";
    confirmations: number;
    requiredConfirmations: number;
    address?: string;
    amountSats?: string;
    txid?: string;
    utxoRef?: string;
  };
  simulation?: {
    action: "starter_strategy" | "withdraw_bitcoin";
    hash: string;
    amountSats: string;
    destinationAddress?: string;
    payload?: string;
    effects: Array<{ label: string; amount: string }>;
    networkFeeSats: string;
    balanceAfterSats: string;
    expiresAt: string;
  };
  approval?: {
    status: "pending" | "approved" | "rejected";
    simulationHash: string;
  };
  execution?: {
    status: "submitted" | "verified";
    txid: string;
    orderId?: string;
  };
  referral?: {
    referrerId: string;
    campaignId: string;
    intendedWorkflow: string;
    strategyTemplateId?: string;
    status: "pending" | "activated";
  };
  updatedAt: string;
};

async function ensureSchema() {
  if (!env.DB) throw new Error("Persistent workflow storage is unavailable");
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS bitagent_workflows (
        id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `),
    env.DB.prepare(`
      CREATE INDEX IF NOT EXISTS bitagent_workflows_updated_idx
      ON bitagent_workflows (updated_at)
    `)
  ]);
}

export async function getWorkflow(id: string): Promise<WebWorkflow | null> {
  await ensureSchema();
  const row = await env.DB.prepare(
    "SELECT state_json FROM bitagent_workflows WHERE id = ? LIMIT 1"
  ).bind(id).first<{ state_json: string }>();
  return row ? JSON.parse(row.state_json) as WebWorkflow : null;
}

export async function saveWorkflow(state: WebWorkflow) {
  await ensureSchema();
  await env.DB.prepare(`
    INSERT INTO bitagent_workflows (id, state_json, created_at, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      state_json = excluded.state_json,
      updated_at = CURRENT_TIMESTAMP
  `).bind(state.id, JSON.stringify(state)).run();
}
