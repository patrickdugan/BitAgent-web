# BitAgent Launch Kernel Site

D1-backed, referral-driven browser demo for the three-intent BitAgent launch
kernel. It is deliberately scripted and broadcasts no Bitcoin or TradeLayer
transaction.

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

Production enablement requires the wallet authority, live Bitcoin observer,
real quote/configuration, execution broker, independent verification, and
access-control work listed in the parent repository's
`docs/launch-readiness.md`.
