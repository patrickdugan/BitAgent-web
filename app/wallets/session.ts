import type { OriginWalletAccount, OriginWalletProvider, OriginWalletSession } from "./types";

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

export async function sha256(value: unknown) {
  const bytes = new TextEncoder().encode(typeof value === "string" ? value : canonical(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function publicSession(provider: OriginWalletProvider, accounts: OriginWalletAccount[]): Promise<OriginWalletSession> {
  if (accounts.length === 0) throw new Error(`${provider} returned no Sepolia or Solana devnet account`);
  const connectedAt = new Date().toISOString();
  return {
    provider,
    status: "connected",
    accounts,
    connectedAt,
    sessionHash: await sha256({ provider, accounts, connectedAt })
  };
}

export async function assertApprovedPlan(
  provider: OriginWalletProvider,
  session: OriginWalletSession,
  plan: { provider: OriginWalletProvider; from: string; environment: "ethereum" | "solana"; caip2: string; expiresAt: string; simulationHash: string },
  approvedSimulationHash: string
) {
  if (plan.provider !== provider || session.provider !== provider) throw new Error("Wallet provider does not match the simulation");
  if (plan.simulationHash !== approvedSimulationHash) throw new Error("Wallet approval does not match the exact simulation");
  const { simulationHash, ...unsigned } = plan;
  if (await sha256(unsigned) !== simulationHash) throw new Error("Wallet transaction changed after simulation");
  if (Date.now() >= Date.parse(plan.expiresAt)) throw new Error("The wallet transaction simulation is stale");
  const account = session.accounts.find((item) => item.environment === plan.environment && item.caip2 === plan.caip2);
  const matches = plan.environment === "ethereum"
    ? account?.address.toLowerCase() === plan.from.toLowerCase()
    : account?.address === plan.from;
  if (!matches) throw new Error("Connected wallet account does not match the simulation");
}
