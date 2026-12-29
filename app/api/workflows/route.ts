import { getWorkflow, saveWorkflow, type WebWorkflow } from "../../../db/workflows";

const DEMO_ADDRESS = "tb1qaq2r94k56d0p3jfelkwf8e4ec3cf826fc32fx7";
const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BECH32M_CONST = 0x2bc830a3;
const MAX_BITCOIN_SUPPLY_SATS = 2_100_000_000_000_000n;
const WORKFLOW_ID_PATTERN = /^workflow_[a-f0-9]{24,64}$/;
const REFERRAL_FIELD_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const POSITIVE_SATS_PATTERN = /^[1-9]\d{0,15}$/;
const SECRET_KEY_PATTERN = /(?:private.?key|seed|mnemonic|recovery.?phrase|passphrase|secret|wif|xprv|tprv|nsec)/i;
const MAX_SECRET_SCAN_DEPTH = 16;
const MAX_ORIGIN_WALLET_ACCOUNTS = 16;

class WorkflowError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function parsePositiveSats(value: unknown, label: string): bigint {
  if (typeof value !== "string" || !POSITIVE_SATS_PATTERN.test(value)) {
    throw new WorkflowError(`${label} must be a positive integer satoshi amount`);
  }
  const amount = BigInt(value);
  if (amount <= 0n || amount > MAX_BITCOIN_SUPPLY_SATS) {
    throw new WorkflowError(`${label} exceeds valid Bitcoin supply bounds`);
  }
  return amount;
}

function parseOptionalReferralField(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !REFERRAL_FIELD_PATTERN.test(value)) {
    throw new WorkflowError(`Referral ${label} is invalid`);
  }
  return value;
}

function enforceSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) return;
  const requestOrigin = new URL(request.url).origin;
  if (origin !== requestOrigin) {
    throw new WorkflowError("Cross-origin workflow mutation is forbidden", 403);
  }
}

function bech32Polymod(values: number[]) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let index = 0; index < generators.length; index++) {
      if ((top >>> index) & 1) checksum ^= generators[index];
    }
  }
  return checksum >>> 0;
}

function convertBits(values: number[], from: number, to: number) {
  let accumulator = 0;
  let bits = 0;
  const output: number[] = [];
  const mask = (1 << to) - 1;
  for (const value of values) {
    if (value < 0 || value >>> from !== 0) throw new Error("invalid address data");
    accumulator = (accumulator << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      output.push((accumulator >>> bits) & mask);
    }
  }
  if (bits >= from || ((accumulator << (to - bits)) & mask)) {
    throw new Error("invalid address padding");
  }
  return output;
}

async function isValidTestnetAddress(address: string) {
  try {
    if (typeof address !== "string" || address.length < 14 || address.length > 90) return false;
    if (/^tb1/i.test(address)) {
      if (address !== address.toLowerCase() && address !== address.toUpperCase()) return false;
      const normalized = address.toLowerCase();
      const separator = normalized.lastIndexOf("1");
      if (separator < 1 || separator + 7 > normalized.length || normalized.length > 90) return false;
      const hrp = normalized.slice(0, separator);
      const data = Array.from(normalized.slice(separator + 1), (character) => {
        const value = BECH32_ALPHABET.indexOf(character);
        if (value < 0) throw new Error("invalid character");
        return value;
      });
      const expanded = [
        ...Array.from(hrp, (character) => character.charCodeAt(0) >>> 5),
        0,
        ...Array.from(hrp, (character) => character.charCodeAt(0) & 31)
      ];
      const checksum = bech32Polymod([...expanded, ...data]);
      const payload = data.slice(0, -6);
      const version = payload[0];
      if (hrp !== "tb" || version === undefined || version > 16) return false;
      const program = convertBits(payload.slice(1), 5, 8);
      if (program.length < 2 || program.length > 40) return false;
      if (version === 0 && ![20, 32].includes(program.length)) return false;
      return version === 0 ? checksum === 1 : checksum === BECH32M_CONST;
    }

    if (address.length < 26 || address.length > 35) return false;
    let value = 0n;
    for (const character of address) {
      const digit = BASE58_ALPHABET.indexOf(character);
      if (digit < 0) return false;
      value = value * 58n + BigInt(digit);
    }
    let hex = value === 0n ? "" : value.toString(16);
    if (hex.length % 2) hex = `0${hex}`;
    const decoded = hex
      ? Array.from({ length: hex.length / 2 }, (_, index) =>
          Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16))
      : [];
    let leading = 0;
    while (address[leading] === "1") leading++;
    const bytes = new Uint8Array([...new Array(leading).fill(0), ...decoded]);
    if (bytes.length !== 25 || ![111, 196].includes(bytes[0])) return false;
    const body = bytes.slice(0, 21);
    const first = await crypto.subtle.digest("SHA-256", body);
    const second = new Uint8Array(await crypto.subtle.digest("SHA-256", first));
    return bytes.slice(21).every((byte, index) => byte === second[index]);
  } catch {
    return false;
  }
}

async function hash(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (item) => item.toString(16).padStart(2, "0")).join("");
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

async function validateOriginWallet(value: unknown): Promise<NonNullable<WebWorkflow["originWallet"]>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WorkflowError("Public origin-wallet session is required");
  }
  const rejectSecrets = (child: unknown, field = "originWallet", depth = 0) => {
    if (depth > MAX_SECRET_SCAN_DEPTH) {
      throw new WorkflowError("Origin-wallet payload exceeds maximum nesting depth");
    }
    if (!child || typeof child !== "object") return;
    for (const [key, nested] of Object.entries(child as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key)) {
        throw new WorkflowError(`Secret-bearing field ${field}.${key} is prohibited`);
      }
      rejectSecrets(nested, `${field}.${key}`, depth + 1);
    }
  };
  rejectSecrets(value);
  const raw = value as Record<string, unknown>;
  if (raw.provider !== "phantom" && raw.provider !== "metamask") {
    throw new WorkflowError("Unsupported origin-wallet provider");
  }
  if (raw.status !== "connected" || !Array.isArray(raw.accounts) || raw.accounts.length === 0) {
    throw new WorkflowError("Origin wallet returned no connected accounts");
  }
  if (raw.accounts.length > MAX_ORIGIN_WALLET_ACCOUNTS) {
    throw new WorkflowError("Origin wallet returned too many accounts");
  }
  if (typeof raw.connectedAt !== "string" || !Number.isFinite(Date.parse(raw.connectedAt))) {
    throw new WorkflowError("Origin-wallet session time is invalid");
  }
  const accounts = raw.accounts.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new WorkflowError("Origin-wallet account is invalid");
    }
    const account = entry as Record<string, unknown>;
    const ethereum = account.environment === "ethereum"
      && account.network === "sepolia"
      && account.caip2 === "eip155:11155111"
      && typeof account.address === "string"
      && /^0x[a-fA-F0-9]{40}$/.test(account.address);
    const solana = account.environment === "solana"
      && account.network === "devnet"
      && account.caip2 === "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"
      && typeof account.address === "string"
      && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(account.address);
    if (!ethereum && !solana) {
      throw new WorkflowError("Origin-wallet account does not match a supported testnet scope");
    }
    const caip10 = `${account.caip2}:${account.address}`;
    if (account.caip10 !== caip10) throw new WorkflowError("Origin-wallet CAIP-10 account is inconsistent");
    return {
      environment: account.environment as "ethereum" | "solana",
      network: account.network as "sepolia" | "devnet",
      address: String(account.address),
      caip2: account.caip2 as "eip155:11155111" | "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      caip10
    };
  });
  const expectedHash = await hash(canonical({ provider: raw.provider, accounts, connectedAt: raw.connectedAt }));
  if (raw.sessionHash !== expectedHash) throw new WorkflowError("Origin-wallet session hash is invalid");
  return {
    provider: raw.provider,
    status: "connected",
    accounts,
    connectedAt: raw.connectedAt,
    sessionHash: expectedHash
  };
}

function response(state: WebWorkflow, status = 200) {
  return Response.json({ state }, {
    status,
    headers: { "cache-control": "no-store" }
  });
}

function errorResponse(message: string, status: number) {
  return Response.json({ error: message }, {
    status,
    headers: { "cache-control": "no-store" }
  });
}

function requireState(state: WebWorkflow | null): WebWorkflow {
  if (!state) throw new WorkflowError("Workflow was not found", 404);
  return state;
}

function fresh(state: WebWorkflow) {
  if (!state.simulation) throw new WorkflowError("Simulate the action first");
  const expiresMs = Date.parse(state.simulation.expiresAt);
  if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs) {
    throw new WorkflowError("The simulation is stale. Simulate again before approval.");
  }
  return state.simulation;
}

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id || !WORKFLOW_ID_PATTERN.test(id)) {
    return errorResponse("Valid workflow id is required", 400);
  }
  const state = await getWorkflow(id);
  if (!state) return errorResponse("Workflow was not found", 404);
  return response(state);
}

export async function POST(request: Request) {
  try {
    enforceSameOrigin(request);
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      throw new WorkflowError("Content-Type must be application/json", 415);
    }
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      throw new WorkflowError("Request body must be valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new WorkflowError("Request body must be a JSON object");
    }
    const input = parsed as {
      operation?: string;
      workflowId?: string;
      amountSats?: string;
      destinationAddress?: string;
      decision?: string;
      originWallet?: unknown;
      referral?: {
        referrerId?: string;
        campaignId?: string;
        intendedWorkflow?: string;
        strategyTemplateId?: string;
      };
    };
    const now = new Date().toISOString();
    if (input.operation === "start") {
      const rawReferral = input.referral && typeof input.referral === "object" && !Array.isArray(input.referral)
        ? input.referral
        : undefined;
      const intended = rawReferral?.intendedWorkflow;
      const intent = intended === "starter_strategy" || intended === "withdraw_bitcoin"
        ? intended
        : "deposit_bitcoin";
      const referrerId = parseOptionalReferralField(rawReferral?.referrerId, "referrerId");
      const campaignId = parseOptionalReferralField(rawReferral?.campaignId, "campaignId");
      const strategyTemplateId = parseOptionalReferralField(rawReferral?.strategyTemplateId, "strategyTemplateId");
      const id = `workflow_${(await hash(`${now}:${crypto.randomUUID()}`)).slice(0, 32)}`;
      const state: WebWorkflow = {
        id,
        stage: "wallet_required",
        currentIntent: intent,
        wallet: { connected: false, confirmedBalanceSats: "0" },
        deposit: { status: "not_started", confirmations: 0, requiredConfirmations: 2 },
        referral: referrerId && campaignId
          ? {
              referrerId,
              campaignId,
              intendedWorkflow: intent,
              strategyTemplateId,
              status: "pending"
            }
          : undefined,
        updatedAt: now
      };
      await saveWorkflow(state);
      return response(state, 201);
    }

    const workflowId = typeof input.workflowId === "string" ? input.workflowId : "";
    if (!WORKFLOW_ID_PATTERN.test(workflowId)) {
      throw new WorkflowError("Workflow was not found", 404);
    }
    const state = requireState(await getWorkflow(workflowId));
    if (input.operation === "connect_origin_wallet") {
      state.originWallet = await validateOriginWallet(input.originWallet);
    } else if (input.operation === "connect") {
      if (!state.wallet.connected) {
        state.wallet.connected = true;
        state.wallet.address = DEMO_ADDRESS;
        state.stage = "deposit_address_ready";
      }
    } else if (input.operation === "prepare_deposit") {
      if (!state.wallet.connected) throw new WorkflowError("Connect the demo wallet first");
      if (state.deposit.status === "confirmed") {
        throw new WorkflowError("Deposit is already confirmed for this workflow");
      }
      state.deposit = {
        status: "awaiting",
        confirmations: 0,
        requiredConfirmations: 2,
        address: state.wallet.address
      };
      state.stage = "deposit_pending";
    } else if (input.operation === "confirm_deposit") {
      if (state.deposit.status !== "awaiting") throw new WorkflowError("Prepare the deposit address first");
      const amount = parsePositiveSats(input.amountSats, "Deposit amount");
      const txid = await hash(`${state.id}:deposit`);
      state.deposit = {
        ...state.deposit,
        status: "confirmed",
        confirmations: 2,
        amountSats: amount.toString(),
        txid,
        utxoRef: await hash(`${txid}:0:${amount}`)
      };
      state.wallet.confirmedBalanceSats = amount.toString();
      state.stage = "deposit_confirmed";
    } else if (input.operation === "simulate_strategy") {
      if (!state.wallet.connected || state.deposit.status !== "confirmed") {
        throw new WorkflowError("The Bitcoin deposit is not confirmed");
      }
      const amount = parsePositiveSats(input.amountSats, "Strategy amount");
      const fee = 900n;
      const balance = BigInt(state.wallet.confirmedBalanceSats);
      if (amount + fee > balance) throw new WorkflowError("Insufficient confirmed balance");
      const expectedAtoms = amount * 6500000n / 100n;
      const payload = `tl5${(1).toString(36)},${(2).toString(36)},${amount.toString(36)},${expectedAtoms.toString(36)},0,1`;
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const simulationHash = await hash(JSON.stringify({ amount: amount.toString(), fee: "900", payload, expiresAt }));
      state.currentIntent = "starter_strategy";
      state.simulation = {
        action: "starter_strategy",
        hash: simulationHash,
        amountSats: amount.toString(),
        payload,
        effects: [
          { label: "Lock tlBTC", amount: `${amount} sats` },
          { label: "Limit credit", amount: `${expectedAtoms} tlUSD atoms` },
          { label: "Create", amount: "1 post-only order" }
        ],
        networkFeeSats: "900",
        balanceAfterSats: (balance - amount - fee).toString(),
        expiresAt
      };
      state.approval = undefined;
      state.execution = undefined;
      state.stage = "strategy_simulated";
    } else if (input.operation === "simulate_withdrawal") {
      if (!state.wallet.connected) throw new WorkflowError("Connect the demo wallet first");
      const amount = parsePositiveSats(input.amountSats, "Withdrawal amount");
      const fee = 600n;
      const balance = BigInt(state.wallet.confirmedBalanceSats);
      const destinationAddress = typeof input.destinationAddress === "string" ? input.destinationAddress : "";
      if (!(await isValidTestnetAddress(destinationAddress))) {
        throw new WorkflowError("Enter a valid Bitcoin testnet address");
      }
      if (amount + fee > balance) throw new WorkflowError("Insufficient confirmed balance");
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      state.currentIntent = "withdraw_bitcoin";
      state.simulation = {
        action: "withdraw_bitcoin",
        hash: await hash(JSON.stringify({ amount: amount.toString(), fee: "600", destinationAddress, expiresAt })),
        amountSats: amount.toString(),
        destinationAddress,
        effects: [{ label: "Send BTC", amount: `${amount} sats` }],
        networkFeeSats: "600",
        balanceAfterSats: (balance - amount - fee).toString(),
        expiresAt
      };
      state.approval = undefined;
      state.execution = undefined;
      state.stage = "withdrawal_simulated";
    } else if (input.operation === "request_approval") {
      const simulation = fresh(state);
      if (state.execution) {
        throw new WorkflowError("This simulation has already been executed");
      }
      state.approval = { status: "pending", simulationHash: simulation.hash };
      state.stage = `${simulation.action === "starter_strategy" ? "strategy" : "withdrawal"}_approval_pending`;
    } else if (input.operation === "resolve_approval") {
      const simulation = fresh(state);
      if (state.execution) {
        throw new WorkflowError("This simulation has already been executed");
      }
      if (state.approval?.status !== "pending" || state.approval.simulationHash !== simulation.hash) {
        throw new WorkflowError("No wallet approval is pending");
      }
      if (input.decision !== "approve" && input.decision !== "reject") {
        throw new WorkflowError("Approval decision must be approve or reject");
      }
      state.approval.status = input.decision === "approve" ? "approved" : "rejected";
      state.stage = state.approval.status === "approved"
        ? `${simulation.action === "starter_strategy" ? "strategy" : "withdrawal"}_approved`
        : `${simulation.action === "starter_strategy" ? "strategy" : "withdrawal"}_simulated`;
    } else if (input.operation === "execute") {
      const simulation = fresh(state);
      if (state.approval?.status !== "approved" || state.approval.simulationHash !== simulation.hash) {
        throw new WorkflowError("The exact simulation is not approved");
      }
      if (state.execution?.status === "verified") {
        throw new WorkflowError("This simulation has already been verified");
      }
      if (!state.execution) {
        state.execution = {
          status: "submitted",
          txid: await hash(`${state.id}:${simulation.hash}:scripted-demo`),
          orderId: simulation.action === "starter_strategy"
            ? `order_${simulation.hash.slice(0, 20)}`
            : undefined
        };
      }
      state.stage = `${simulation.action === "starter_strategy" ? "strategy" : "withdrawal"}_submitted`;
    } else if (input.operation === "verify") {
      const simulation = state.simulation;
      if (!simulation || !state.execution) {
        throw new WorkflowError("Execute the approved simulation first");
      }
      if (state.approval?.status !== "approved" || state.approval.simulationHash !== simulation.hash) {
        throw new WorkflowError("The exact simulation is not approved");
      }
      if (state.execution.status !== "submitted") {
        throw new WorkflowError("This execution has already been verified");
      }
      state.execution.status = "verified";
      state.wallet.confirmedBalanceSats = simulation.balanceAfterSats;
      state.stage = `${simulation.action === "starter_strategy" ? "strategy" : "withdrawal"}_verified`;
      if (simulation.action === "starter_strategy" && state.referral?.status === "pending") {
        state.referral.status = "activated";
      }
    } else {
      throw new WorkflowError("Unsupported operation");
    }
    state.updatedAt = now;
    await saveWorkflow(state);
    return response(state);
  } catch (error) {
    if (error instanceof WorkflowError) {
      return errorResponse(error.message, error.status);
    }
    return errorResponse("Workflow action failed", 500);
  }
}
