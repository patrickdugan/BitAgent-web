"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import type { OriginWalletSession } from "./wallets/types";

type WebWorkflow = {
  id: string;
  stage: string;
  currentIntent: "deposit_bitcoin" | "starter_strategy" | "withdraw_bitcoin";
  wallet: { connected: boolean; address?: string; confirmedBalanceSats: string };
  originWallet?: OriginWalletSession;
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
  approval?: { status: "pending" | "approved" | "rejected"; simulationHash: string };
  execution?: { status: "submitted" | "verified"; txid: string; orderId?: string };
  referral?: {
    referrerId: string;
    campaignId: string;
    intendedWorkflow: string;
    strategyTemplateId?: string;
    status: "pending" | "activated";
  };
};

type Message = { role: "agent" | "user"; text: string };

async function request(body: Record<string, unknown>) {
  const response = await fetch("/api/workflows", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json() as { state?: WebWorkflow; error?: string };
  if (!response.ok || !result.state) throw new Error(result.error || "BitAgent action failed");
  return result.state;
}

function referralInput() {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("ref") || !params.has("campaign") || !params.has("workflow")) return null;
  return {
    referrerId: params.get("ref") || "",
    campaignId: params.get("campaign") || "",
    intendedWorkflow: params.get("workflow") || "deposit_bitcoin",
    strategyTemplateId: params.get("strategy") || undefined
  };
}

function amountFrom(message: string) {
  const sats = message.match(/(\d[\d,_]*)\s*(?:sat|sats|satoshi|satoshis)/i);
  if (sats) return BigInt(sats[1].replace(/[,_]/g, "")).toString();
  const btc = message.match(/(\d+(?:\.\d{1,8})?)\s*(?:btc|bitcoin)/i);
  if (!btc) return null;
  const [whole, fraction = ""] = btc[1].split(".");
  return (BigInt(whole) * 100000000n + BigInt((fraction + "00000000").slice(0, 8))).toString();
}

const journeyLabels = ["Wallet", "Bitcoin deposit", "Starter strategy", "Withdraw"];

export function LaunchClient() {
  const [state, setState] = useState<WebWorkflow | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [depositAmount, setDepositAmount] = useState("250000");
  const [strategyAmount, setStrategyAmount] = useState("100000");
  const [withdrawAmount, setWithdrawAmount] = useState("50000");
  const [withdrawAddress, setWithdrawAddress] = useState("");
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [fundingRail, setFundingRail] = useState<"bitcoin" | "near_intents">("bitcoin");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const referral = referralInput();
        const referralKey = referral ? JSON.stringify(referral) : "organic";
        const saved = localStorage.getItem("bitagent.web.workflow");
        const savedKey = localStorage.getItem("bitagent.web.referral");
        if (saved && savedKey === referralKey) {
          const response = await fetch(`/api/workflows?id=${encodeURIComponent(saved)}`, {
            cache: "no-store"
          });
          if (response.ok) {
            const result = await response.json() as { state: WebWorkflow };
            setState(result.state);
            setWithdrawAddress(result.state.wallet.address || "");
            setMessages([{ role: "agent", text: "Welcome back. Your last durable workflow state has been restored." }]);
            return;
          }
        }
        const created = await request({ operation: "start", referral });
        localStorage.setItem("bitagent.web.workflow", created.id);
        localStorage.setItem("bitagent.web.referral", referralKey);
        setState(created);
        setMessages([{
          role: "agent",
          text: created.currentIntent === "starter_strategy"
            ? "This referral opens directly into the starter TradeLayer strategy. First, connect a wallet and confirm a Bitcoin deposit."
            : created.currentIntent === "withdraw_bitcoin"
              ? "I’ll help you withdraw remaining Bitcoin after verifying your public wallet state."
              : "I’ll help you receive a Bitcoin UTXO in a connected TradeLayer wallet."
        }]);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Unable to start BitAgent");
      }
    })();
  }, []);

  const journey = useMemo(() => {
    if (!state) return journeyLabels.map((label) => ({ label, className: "" }));
    const wallet = state.wallet.connected;
    const deposit = state.deposit.status === "confirmed";
    const strategy = state.stage === "strategy_verified"
      || (state.execution?.status === "verified" && state.simulation?.action === "starter_strategy")
      || state.referral?.status === "activated";
    const withdraw = state.stage === "withdrawal_verified";
    const done = [wallet, deposit, strategy, withdraw];
    const current = done.findIndex((value) => !value);
    return journeyLabels.map((label, index) => ({
      label,
      className: done[index] ? "complete" : index === current ? "current" : ""
    }));
  }, [state]);

  async function act(operation: string, extra: Record<string, unknown> = {}) {
    if (!state || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await request({ operation, workflowId: state.id, ...extra });
      setState(next);
      if (next.wallet.address && !withdrawAddress) setWithdrawAddress(next.wallet.address);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  async function connectOriginWallet(provider: "phantom" | "metamask") {
    if (!state || busy) return;
    setBusy(true);
    setError("");
    try {
      const originWallet = provider === "phantom"
        ? await (await import("./wallets/phantom")).connectPhantomTestnets()
        : await (await import("./wallets/metamask")).connectMetaMaskTestnets();
      const next = await request({ operation: "connect_origin_wallet", workflowId: state.id, originWallet });
      setState(next);
      setMessages((items) => [...items, {
        role: "agent",
        text: `${provider === "phantom" ? "Phantom" : "MetaMask"} connected with public Sepolia/Solana devnet accounts. No key material was shared.`
      }]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Origin wallet connection failed");
    } finally {
      setBusy(false);
    }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    const message = input.trim();
    if (!message || !state) return;
    setInput("");

    if (/(seed phrase|private key|mnemonic|wif|recovery phrase|xprv|tprv|\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b)/i.test(message)) {
      setMessages((items) => [
        ...items,
        { role: "user", text: "[Redacted — never paste private keys or recovery phrases]" },
        {
          role: "agent",
          text: "Do not share that secret. BitAgent uses only public wallet sessions and can never sign for you."
        }
      ]);
      return;
    }
    setMessages((items) => [...items, { role: "user", text: message }]);
    if (/(autonomous|every asset|leverage|perpetual|option|second strategy)/i.test(message)) {
      setMessages((items) => [...items, {
        role: "agent",
        text: "That action is unsupported. I can only help deposit Bitcoin, simulate the starter strategy, or withdraw Bitcoin."
      }]);
      return;
    }
    if (/(withdraw|cash out|send back)/i.test(message)) {
      const amount = amountFrom(message);
      if (amount) setWithdrawAmount(amount);
      setShowWithdraw(true);
      setMessages((items) => [...items, {
        role: "agent",
        text: `I can simulate the exact destination, amount, fee, and remainder. Your verified balance is ${state.wallet.confirmedBalanceSats} sats.`
      }]);
      return;
    }
    if (/(near intents|cross[- ]chain|phantom|metamask|solana|deposit (?:eth|sol|usdc)|use (?:eth|sol|usdc))/i.test(message)) {
      setFundingRail("near_intents");
      setMessages((items) => [...items, {
        role: "agent",
        text: "NEAR Intents is the cross-chain rail. Connect Phantom first or MetaMask second for public Sepolia and Solana devnet accounts; every funded action still needs an exact simulation and a separate wallet approval."
      }]);
      return;
    }
    if (/(strategy|use part|use some|put .*bitcoin)/i.test(message)) {
      const amount = amountFrom(message);
      if (!state.wallet.connected || state.deposit.status !== "confirmed") {
        setMessages((items) => [...items, {
          role: "agent",
          text: `The strategy is blocked until the wallet is connected and the deposit has ${state.deposit.requiredConfirmations} confirmations.`
        }]);
        return;
      }
      if (!amount) {
        setMessages((items) => [...items, {
          role: "agent",
          text: `Choose an exact amount. The confirmed balance is ${state.wallet.confirmedBalanceSats} sats.`
        }]);
        return;
      }
      setStrategyAmount(amount);
      setMessages((items) => [...items, {
        role: "agent",
        text: `I’ll simulate an order using exactly ${amount} sats. Simulation cannot sign or broadcast.`
      }]);
      await act("simulate_strategy", { amountSats: amount });
      return;
    }
    if (/(deposit|receive bitcoin|fund my wallet|bitcoin address)/i.test(message)) {
      setMessages((items) => [...items, {
        role: "agent",
        text: state.wallet.connected
          ? "Generate the wallet-owned deposit address, then wait for two confirmations."
          : "Connect or create a wallet first. BitAgent will never request its recovery phrase."
      }]);
      return;
    }
    setMessages((items) => [...items, {
      role: "agent",
      text: "I currently support three requests: deposit Bitcoin, use the starter strategy, or withdraw Bitcoin."
    }]);
  }

  if (!state) {
    return <main className="loading"><div className="brandMark">B</div><p>{error || "Restoring BitAgent…"}</p></main>;
  }

  const simulation = state.simulation;
  const approval = state.approval;
  const execution = state.execution;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand"><span className="brandMark">B</span><span>BitAgent</span></div>
        <div className="network"><span /> BTC testnet4 · Sepolia · Solana devnet · NEAR</div>
      </header>

      <main>
        <section className="hero">
          <p className="eyebrow">Launch kernel · multichain authority, explicit trust</p>
          <h1>Put Bitcoin to work<br />without handing over the keys.</h1>
          <p className="lede">Deposit native Bitcoin or prepare ETH, SOL, and USDC routes through NEAR, with Phantom-first and MetaMask fallback authority, then approve, verify, and withdraw.</p>
          <div className="guardrail">BitAgent never asks for a seed phrase, private key, mnemonic, or WIF.</div>
        </section>

        <section className="workspace">
          <aside>
            <p className="asideLabel">Journey</p>
            <ol className="journey">
              {journey.map((item) => <li className={item.className} key={item.label}>{item.label}</li>)}
            </ol>
            {state.referral && (
              <div className="referral">
                Campaign <strong>{state.referral.campaignId}</strong><br />
                Attribution: {state.referral.status}
              </div>
            )}
          </aside>

          <section className="conversation">
            <div className="conversationHead">
              <div><p className="eyebrow">Guided conversation</p><h2>{state.stage.replaceAll("_", " ")}</h2></div>
              <button className="quiet" onClick={() => location.reload()}>Resume</button>
            </div>

            <div className="messages" aria-live="polite">
              {messages.map((message, index) => (
                <div className={`message ${message.role}`} key={`${message.role}-${index}`}>{message.text}</div>
              ))}
            </div>

            <div className="actionPanel">
              {!state.wallet.connected ? (
                <article className="card">
                  <h3>Create or connect a TradeLayer wallet</h3>
                  <p>Only a public demo session and address are shared.</p>
                  <div className="buttonRow">
                    <button className="primary" disabled={busy} onClick={() => act("connect")}>Create demo wallet</button>
                    <button className="secondary" disabled={busy} onClick={() => act("connect")}>Connect demo wallet</button>
                  </div>
                </article>
              ) : (
                <article className="card compact">
                  <p className="eyebrow">Wallet connected</p>
                  <h3>{state.wallet.confirmedBalanceSats} confirmed sats</h3>
                  <p className="mono">{state.wallet.address}</p>
                </article>
              )}

              {state.wallet.connected && state.deposit.status === "not_started" && (
                <article className="card">
                  <p className="eyebrow">Funding rail</p>
                  <div className="railChooser" role="group" aria-label="Funding rail">
                    <button
                      className={fundingRail === "bitcoin" ? "railOption active" : "railOption"}
                      onClick={() => setFundingRail("bitcoin")}
                    >
                      <strong>Native Bitcoin</strong>
                      <span>Direct UTXO deposit</span>
                    </button>
                    <button
                      className={fundingRail === "near_intents" ? "railOption active" : "railOption"}
                      onClick={() => setFundingRail("near_intents")}
                    >
                      <strong>ETH / SOL / USDC</strong>
                      <span>NEAR + multichain wallet</span>
                    </button>
                  </div>
                  {fundingRail === "bitcoin" ? (
                    <>
                      <h3>Receive Bitcoin</h3>
                      <p>Generate the wallet-owned testnet deposit address.</p>
                      <button className="primary" disabled={busy} onClick={() => act("prepare_deposit")}>Generate deposit address</button>
                    </>
                  ) : (
                    <div className="nearRail">
                      <h3>NEAR Intents cross-chain entry</h3>
                      <p>Official 1Click quote/status adapter: current token discovery, minimum BTC output, fees, refund state, and destination transaction evidence.</p>
                      <div className="effects">
                        <div className="effect"><span>Ethereum</span><strong>Sepolia</strong></div>
                        <div className="effect"><span>Solana</span><strong>Devnet</strong></div>
                        <div className="effect"><span>Exit</span><strong>Native BTC</strong></div>
                      </div>
                      {!state.originWallet ? (
                        <>
                          <p>Connect only public accounts. BitAgent receives no generic wallet RPC capability.</p>
                          <div className="buttonRow">
                            <button className="primary" disabled={busy} onClick={() => connectOriginWallet("phantom")}>Connect Phantom</button>
                            <button className="secondary" disabled={busy} onClick={() => connectOriginWallet("metamask")}>Connect MetaMask</button>
                          </div>
                        </>
                      ) : (
                        <div className="originSession">
                          <p className="eyebrow">{state.originWallet.provider} connected</p>
                          {state.originWallet.accounts.map((account) => (
                            <p className="mono" key={account.caip10}>{account.environment} · {account.address}</p>
                          ))}
                        </div>
                      )}
                      <p className="railNotice">Testnet connectors are live locally. No transfer is requested until a current quote produces exact effects, fees, expiry, and a matching approval hash.</p>
                    </div>
                  )}
                </article>
              )}

              {state.deposit.status === "awaiting" && (
                <article className="card">
                  <p className="eyebrow">Deposit address</p>
                  <p className="mono">{state.deposit.address}</p>
                  <p>This scripted journey records a deterministic two-confirmation testnet UTXO.</p>
                  <div className="fieldRow">
                    <input aria-label="Deposit amount in sats" value={depositAmount} onChange={(event) => setDepositAmount(event.target.value)} />
                    <button className="primary" disabled={busy} onClick={() => act("confirm_deposit", { amountSats: depositAmount })}>Record demo UTXO</button>
                  </div>
                </article>
              )}

              {state.deposit.status === "confirmed" && (
                <article className="card compact">
                  <p className="eyebrow">UTXO confirmed</p>
                  <h3>{state.deposit.amountSats} sats received</h3>
                  <p className="mono">{state.deposit.txid}:0</p>
                  <p className="mono">UTXO-Ref {state.deposit.utxoRef}</p>
                </article>
              )}

              {state.deposit.status === "confirmed" && !simulation && (
                <article className="card">
                  <h3>Starter TradeLayer strategy</h3>
                  <p>One post-only tlBTC-for-tlUSD limit order. No other strategy is supported.</p>
                  <div className="fieldRow">
                    <input aria-label="Strategy amount in sats" value={strategyAmount} onChange={(event) => setStrategyAmount(event.target.value)} />
                    <button className="primary" disabled={busy} onClick={() => act("simulate_strategy", { amountSats: strategyAmount })}>Simulate exact order</button>
                  </div>
                </article>
              )}

              {simulation && (
                <article className="card">
                  <p className="eyebrow">Exact simulation</p>
                  <h3>{simulation.action === "starter_strategy" ? "Post-only tlBTC → tlUSD order" : "Bitcoin withdrawal"}</h3>
                  <div className="effects">
                    {simulation.effects.map((effect) => (
                      <div className="effect" key={effect.label}><span>{effect.label}</span><strong>{effect.amount}</strong></div>
                    ))}
                  </div>
                  <p>Network fee: <strong>{simulation.networkFeeSats} sats</strong> · Remaining: <strong>{simulation.balanceAfterSats} sats</strong></p>
                  {simulation.destinationAddress && <p className="mono">{simulation.destinationAddress}</p>}
                  {simulation.payload && <><p>TradeLayer payload</p><p className="mono">{simulation.payload}</p></>}
                  <p className="mono">Simulation {simulation.hash}</p>
                </article>
              )}

              {simulation && !approval && (
                <article className="card">
                  <h3>Wallet approval required</h3>
                  <p>Review the exact effects and fee above. Approval is bound to this simulation hash.</p>
                  <button className="primary" disabled={busy} onClick={() => act("request_approval")}>Request demo wallet approval</button>
                </article>
              )}

              {approval?.status === "pending" && (
                <article className="card approval">
                  <p className="eyebrow">Approval boundary</p>
                  <h3>Approve these exact effects?</h3>
                  <div className="buttonRow">
                    <button className="primary" disabled={busy} onClick={() => act("resolve_approval", { decision: "approve" })}>Approve in demo wallet</button>
                    <button className="danger" disabled={busy} onClick={() => act("resolve_approval", { decision: "reject" })}>Reject</button>
                  </div>
                </article>
              )}

              {approval?.status === "approved" && !execution && (
                <article className="card">
                  <h3>Exact action approved</h3>
                  <p>The one-time approval cannot authorize a changed amount, fee, or destination.</p>
                  <button className="primary" disabled={busy} onClick={() => act("execute")}>Execute scripted action</button>
                </article>
              )}

              {execution?.status === "submitted" && (
                <article className="card">
                  <h3>Submitted, not verified</h3>
                  <p className="mono">{execution.txid}</p>
                  <button className="primary" disabled={busy} onClick={() => act("verify")}>Verify result</button>
                </article>
              )}

              {execution?.status === "verified" && (
                <article className="card verified">
                  <p className="eyebrow">Verified</p>
                  <h3>{simulation?.action === "starter_strategy" ? "Starter order verified" : "Bitcoin withdrawal verified"}</h3>
                  <p className="mono">{execution.orderId || execution.txid}</p>
                </article>
              )}

              {(showWithdraw || state.stage === "strategy_verified") && simulation?.action !== "withdraw_bitcoin" && (
                <article className="card">
                  <h3>Withdraw remaining Bitcoin</h3>
                  <p>Simulation validates the exact amount, network fee, destination, and remainder.</p>
                  <div className="fieldStack">
                    <input aria-label="Withdrawal address" value={withdrawAddress} onChange={(event) => setWithdrawAddress(event.target.value)} />
                    <div className="fieldRow">
                      <input aria-label="Withdrawal amount in sats" value={withdrawAmount} onChange={(event) => setWithdrawAmount(event.target.value)} />
                      <button className="primary" disabled={busy} onClick={() => act("simulate_withdrawal", {
                        amountSats: withdrawAmount,
                        destinationAddress: withdrawAddress
                      })}>Simulate withdrawal</button>
                    </div>
                  </div>
                </article>
              )}

              {error && <div className="errorCard">{error}</div>}
            </div>

            <div className="quickPrompts">
              {[
                "Help me deposit Bitcoin.",
                "Use USDC from Phantom through NEAR Intents.",
                "Use 100000 sats in the starter TradeLayer strategy.",
                "Help me withdraw my Bitcoin."
              ].map((prompt) => <button key={prompt} onClick={() => setInput(prompt)}>{prompt}</button>)}
            </div>

            <form className="composer" onSubmit={sendMessage}>
              <label className="srOnly" htmlFor="message">Ask BitAgent</label>
              <input id="message" value={input} onChange={(event) => setInput(event.target.value)} placeholder="Ask BitAgent what you want to do…" />
              <button type="submit">Send</button>
            </form>
          </section>
        </section>
      </main>

      <footer>
        <span>Simulation-first · explicit approval · verifiable outcomes</span>
        <span>Testnet only — wallet prompts remain simulation-bound.</span>
      </footer>
    </div>
  );
}
