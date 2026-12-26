# Examples

Small scripts that read Probex straight from Arc Testnet. They need no key, no account and no database, and they send nothing.

```bash
npm ci
npm run example:markets
```

| Example | What it shows |
|---|---|
| [`list-markets.mjs`](list-markets.mjs) | Every market with its question, price and state |
| [`payout.mjs`](payout.mjs) | What a trade really pays, from the same quote the website uses |

```bash
npm run example:payout -- 0x23919031D25A577766642370790F59aed329D28A YES 10
```

[`arc.mjs`](arc.mjs) holds the connection and the few contract functions they use. To use your own Arc node, set `ARC_RPC_URL`.

All functions are in the [contract reference](https://theprobex.xyz/docs/contract-reference).
