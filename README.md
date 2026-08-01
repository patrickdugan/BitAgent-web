# BitAgent Launch Kernel Site

D1-backed, referral-driven browser demo for the three-intent BitAgent launch
kernel. Bitcoin and TradeLayer actions remain scripted. Phantom and MetaMask
can establish public Sepolia/Solana-devnet sessions, but connection alone never
requests or broadcasts a transaction.

Requirements: Node.js 22.13 or newer.

```bash
npm install
npm run db:generate
npm test
npm run lint
npm run dev
```

The D1 workflow record is authoritative. Browser storage contains only the
opaque workflow ID and referral key. Referral attribution changes from
`pending` to `activated` only after the starter strategy is verified.

For the local wallet check, open the HTTPS/localhost development URL, choose
the NEAR funding rail, and connect Phantom first or MetaMask second. Review the
extension's Sepolia and Solana-devnet scope prompt. The resulting D1 state must
contain public CAIP accounts and a session hash only—never a seed phrase,
private key, unrestricted provider object, or signed transaction.

Production enablement requires the wallet authority, live Bitcoin observer,
real quote/configuration, execution broker, independent verification, and
access-control work listed in the parent repository's
`docs/launch-readiness.md`.
