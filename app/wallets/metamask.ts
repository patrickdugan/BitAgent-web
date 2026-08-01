import { assertApprovedPlan, publicSession } from "./session";
import type { BrowserWalletExecution, BrowserWalletPlan, OriginWalletAccount, OriginWalletSession } from "./types";
import { SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";

type MetaMaskClient = Awaited<ReturnType<(typeof import("@metamask/connect-multichain"))["createMultichainClient"]>>;
let clientPromise: Promise<MetaMaskClient> | undefined;

const SEPOLIA = "eip155:11155111" as const;
const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;

async function client() {
  if (!clientPromise) {
    clientPromise = import("@metamask/connect-multichain").then(({ createMultichainClient }) => createMultichainClient({
      dapp: { name: "BitAgent", url: window.location.origin },
      api: {
        supportedNetworks: {
          [SEPOLIA]: process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
          [SOLANA_DEVNET]: process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com"
        }
      },
      analytics: { enabled: false },
      ui: { preferExtension: true, showInstallModal: true }
    }));
  }
  return clientPromise;
}

export async function connectMetaMaskTestnets(): Promise<OriginWalletSession> {
  if (!window.isSecureContext) throw new Error("MetaMask Connect requires HTTPS or localhost");
  const metamask = await client();
  await metamask.connect([SEPOLIA, SOLANA_DEVNET], []);
  const session = await metamask.provider.getSession();
  if (!session) throw new Error("MetaMask did not return an active multichain session");
  const accounts: OriginWalletAccount[] = [];
  for (const [scope, permission] of Object.entries(session.sessionScopes)) {
    if (scope !== SEPOLIA && scope !== SOLANA_DEVNET) continue;
    for (const caip10 of permission.accounts || []) {
      const address = caip10.slice(`${scope}:`.length);
      accounts.push(scope === SEPOLIA
        ? { environment: "ethereum", network: "sepolia", address, caip2: SEPOLIA, caip10 }
        : { environment: "solana", network: "devnet", address, caip2: SOLANA_DEVNET, caip10 });
    }
  }
  return publicSession("metamask", accounts);
}

function hex(value: string) {
  return `0x${BigInt(value).toString(16)}`;
}

export async function executeMetaMaskPlan(
  session: OriginWalletSession,
  plan: BrowserWalletPlan,
  approvedSimulationHash: string
): Promise<BrowserWalletExecution> {
  await assertApprovedPlan("metamask", session, plan, approvedSimulationHash);
  const metamask = await client();
  if (plan.environment === "solana") {
    const transaction = Transaction.from(Buffer.from(plan.serializedTransactionBase64, "base64"));
    if (transaction.recentBlockhash !== plan.recentBlockhash || transaction.feePayer?.toBase58() !== plan.from) {
      throw new Error("Serialized Solana transaction does not match the simulation header");
    }
    if (transaction.instructions.length !== 1 || !transaction.instructions[0]?.programId.equals(SystemProgram.programId)) {
      throw new Error("Only one native Solana transfer instruction is supported");
    }
    const transfer = SystemInstruction.decodeTransfer(transaction.instructions[0]);
    if (transfer.fromPubkey.toBase58() !== plan.from || transfer.toPubkey.toBase58() !== plan.to || transfer.lamports !== BigInt(plan.valueLamports)) {
      throw new Error("Serialized Solana effects do not match the simulation");
    }
  }
  const transactionHash = plan.environment === "ethereum"
    ? String(await metamask.invokeMethod({
        scope: plan.caip2,
        request: {
          method: "eth_sendTransaction",
          params: {
            from: plan.from,
            to: plan.to,
            value: hex(plan.valueWei),
            data: plan.data,
            gas: hex(plan.gasLimit),
            maxFeePerGas: hex(plan.maxFeePerGasWei),
            maxPriorityFeePerGas: hex(plan.maxPriorityFeePerGasWei),
            chainId: hex(String(plan.chainId))
          }
        }
      }))
    : String((await metamask.invokeMethod({
        scope: plan.caip2,
        request: {
          method: "signAndSendTransaction",
          params: {
            account: { address: plan.from },
            transaction: plan.serializedTransactionBase64,
            scope: plan.caip2,
            options: { commitment: "confirmed", skipPreflight: "false", maxRetries: 3 }
          }
        }
      }) as { signature: string }).signature);
  return {
    provider: "metamask",
    environment: plan.environment,
    network: plan.network,
    simulationHash: plan.simulationHash,
    transactionHash,
    status: "submitted"
  };
}
