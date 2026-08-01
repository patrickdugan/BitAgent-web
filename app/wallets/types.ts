export type OriginWalletProvider = "phantom" | "metamask";
export type OriginEnvironment = "ethereum" | "solana";

export type OriginWalletAccount = {
  environment: OriginEnvironment;
  network: "sepolia" | "devnet";
  address: string;
  caip2: "eip155:11155111" | "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
  caip10: string;
};

export type OriginWalletSession = {
  provider: OriginWalletProvider;
  status: "connected";
  accounts: OriginWalletAccount[];
  connectedAt: string;
  sessionHash: string;
};

type PlanBase = {
  version: 1;
  rail: "direct_wallet";
  provider: OriginWalletProvider;
  from: string;
  expiresAt: string;
  simulationHash: string;
  status: "simulated";
  effects: Array<{ label: string; amount: string }>;
};

export type EvmWalletPlan = PlanBase & {
  environment: "ethereum";
  network: "sepolia";
  chainId: 11155111;
  caip2: "eip155:11155111";
  action: "native_transfer" | "contract_call";
  to: string;
  valueWei: string;
  data: `0x${string}`;
  gasLimit: string;
  maxFeePerGasWei: string;
  maxPriorityFeePerGasWei: string;
  maximumNetworkFeeWei: string;
};

export type SolanaWalletPlan = PlanBase & {
  environment: "solana";
  network: "devnet";
  caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
  action: "native_transfer";
  to: string;
  valueLamports: string;
  networkFeeLamports: string;
  recentBlockhash: string;
  lastValidBlockHeight: number;
  serializedTransactionBase64: string;
};

export type BrowserWalletPlan = EvmWalletPlan | SolanaWalletPlan;

export type BrowserWalletExecution = {
  provider: OriginWalletProvider;
  environment: OriginEnvironment;
  network: "sepolia" | "devnet";
  simulationHash: string;
  transactionHash: string;
  status: "submitted";
};
