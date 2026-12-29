import type { BrowserWalletPlan, OriginWalletAccount, OriginWalletProvider, OriginWalletSession } from "./types";

const SEPOLIA_CAIP2 = "eip155:11155111";
const SEPOLIA_CHAIN_ID = 11155111;
const SOLANA_DEVNET_CAIP2 = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const ETH_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const ETH_HEX_DATA = /^0x(?:[a-fA-F0-9]{2})*$/;
const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DECIMAL_UINT = /^(?:0|[1-9]\d{0,77})$/;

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

export function decimalToHex(value: string, field = "amount"): `0x${string}` {
  if (typeof value !== "string" || !DECIMAL_UINT.test(value)) {
    throw new Error(`Invalid unsigned integer for ${field}`);
  }
  return `0x${BigInt(value).toString(16)}`;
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
  plan: BrowserWalletPlan,
  approvedSimulationHash: string
) {
  if (plan.provider !== provider || session.provider !== provider || session.status !== "connected") {
    throw new Error("Wallet provider does not match the simulation");
  }
  const expectedSessionHash = await sha256({
    provider: session.provider,
    accounts: session.accounts,
    connectedAt: session.connectedAt
  });
  if (session.sessionHash !== expectedSessionHash) {
    throw new Error("Origin-wallet session integrity check failed");
  }
  if (!approvedSimulationHash || plan.simulationHash !== approvedSimulationHash) {
    throw new Error("Wallet approval does not match the exact simulation");
  }
  const { simulationHash, ...unsigned } = plan;
  if (await sha256(unsigned) !== simulationHash) throw new Error("Wallet transaction changed after simulation");
  const expiresMs = Date.parse(plan.expiresAt);
  if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs) {
    throw new Error("The wallet transaction simulation is stale");
  }
  if (plan.environment === "ethereum") {
    if (plan.network !== "sepolia" || plan.caip2 !== SEPOLIA_CAIP2 || plan.chainId !== SEPOLIA_CHAIN_ID) {
      throw new Error("Only Ethereum Sepolia testnet transactions are supported");
    }
    if (!ETH_ADDRESS.test(plan.from) || !ETH_ADDRESS.test(plan.to)) {
      throw new Error("Ethereum transaction addresses are invalid");
    }
    if (!ETH_HEX_DATA.test(plan.data)) {
      throw new Error("Ethereum transaction calldata is malformed");
    }
    if (plan.action === "native_transfer" && plan.data !== "0x") {
      throw new Error("Native ETH transfers cannot include calldata");
    }
    if (!DECIMAL_UINT.test(plan.valueWei)
      || !DECIMAL_UINT.test(plan.gasLimit)
      || !DECIMAL_UINT.test(plan.maxFeePerGasWei)
      || !DECIMAL_UINT.test(plan.maxPriorityFeePerGasWei)
      || BigInt(plan.gasLimit) <= 0n
      || BigInt(plan.maxFeePerGasWei) <= 0n
      || BigInt(plan.maxPriorityFeePerGasWei) > BigInt(plan.maxFeePerGasWei)) {
      throw new Error("Ethereum transaction amounts or gas parameters are invalid");
    }
  } else if (plan.environment === "solana") {
    if (plan.network !== "devnet" || plan.caip2 !== SOLANA_DEVNET_CAIP2 || plan.action !== "native_transfer") {
      throw new Error("Only Solana devnet native transfers are supported");
    }
    if (!SOL_ADDRESS.test(plan.from) || !SOL_ADDRESS.test(plan.to)) {
      throw new Error("Solana transaction addresses are invalid");
    }
    if (!DECIMAL_UINT.test(plan.valueLamports) || BigInt(plan.valueLamports) <= 0n) {
      throw new Error("Solana transfer lamports must be positive");
    }
  } else {
    throw new Error("Unsupported wallet execution environment");
  }
  const matches = session.accounts.some((item) => {
    if (item.environment !== plan.environment || item.caip2 !== plan.caip2) return false;
    return plan.environment === "ethereum"
      ? item.address.toLowerCase() === plan.from.toLowerCase()
      : item.address === plan.from;
  });
  if (!matches) throw new Error("Connected wallet account does not match the simulation");
}
