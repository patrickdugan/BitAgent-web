import { SystemInstruction, SystemProgram, Transaction } from "@solana/web3.js";
import { assertApprovedPlan, publicSession } from "./session";
import type { BrowserWalletExecution, BrowserWalletPlan, OriginWalletAccount, OriginWalletSession } from "./types";

type PhantomSdk = InstanceType<(typeof import("@phantom/browser-sdk"))["BrowserSDK"]>;
let sdkPromise: Promise<PhantomSdk> | undefined;

async function sdk() {
  if (!sdkPromise) {
    sdkPromise = import("@phantom/browser-sdk").then(({ AddressType, BrowserSDK }) => new BrowserSDK({
      providers: ["injected"],
      addressTypes: [AddressType.solana, AddressType.ethereum]
    }));
  }
  return sdkPromise;
}

export async function connectPhantomTestnets(): Promise<OriginWalletSession> {
  if (!window.isSecureContext) throw new Error("Phantom requires HTTPS or localhost");
  const phantom = await sdk();
  const { AddressType } = await import("@phantom/browser-sdk");
  await phantom.connect({ provider: "injected" });

  const accounts: OriginWalletAccount[] = [];
  for (const item of phantom.getAddresses()) {
    if (item.addressType === AddressType.ethereum) {
      await phantom.ethereum.switchChain(11155111);
      accounts.push({
        environment: "ethereum",
        network: "sepolia",
        address: item.address,
        caip2: "eip155:11155111",
        caip10: `eip155:11155111:${item.address}`
      });
    } else if (item.addressType === AddressType.solana) {
      await phantom.solana.switchNetwork("devnet");
      accounts.push({
        environment: "solana",
        network: "devnet",
        address: item.address,
        caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
        caip10: `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1:${item.address}`
      });
    }
  }
  return publicSession("phantom", accounts);
}

function hex(value: string) {
  return `0x${BigInt(value).toString(16)}`;
}

export async function executePhantomPlan(
  session: OriginWalletSession,
  plan: BrowserWalletPlan,
  approvedSimulationHash: string
): Promise<BrowserWalletExecution> {
  await assertApprovedPlan("phantom", session, plan, approvedSimulationHash);
  const phantom = await sdk();
  let transactionHash: string;
  if (plan.environment === "ethereum") {
    await phantom.ethereum.switchChain(plan.chainId);
    transactionHash = await phantom.ethereum.sendTransaction({
      from: plan.from,
      to: plan.to,
      value: hex(plan.valueWei),
      data: plan.data,
      gas: hex(plan.gasLimit),
      maxFeePerGas: hex(plan.maxFeePerGasWei),
      maxPriorityFeePerGas: hex(plan.maxPriorityFeePerGasWei),
      chainId: hex(String(plan.chainId))
    });
  } else {
    await phantom.solana.switchNetwork("devnet");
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
    transactionHash = (await phantom.solana.signAndSendTransaction(transaction)).signature;
  }
  return {
    provider: "phantom",
    environment: plan.environment,
    network: plan.network,
    simulationHash: plan.simulationHash,
    transactionHash,
    status: "submitted"
  };
}
