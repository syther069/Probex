# Examples

Small scripts that read Probex straight from Arc mainnet. They need no key, no account and no database, and they send nothing.

```bash
npm ci
npm run example:exchange
```

| Example | What it shows |
|---|---|
| [`exchange.mjs`](exchange.mjs) | The limits of the exchange and the USDC it holds |
| [`market.mjs`](market.mjs) | The state and result of one market |

```bash
npm run example:market -- <market ID>
```

[`arc.mjs`](arc.mjs) holds the connection and the few contract functions they use. To use your own Arc node, set `ARC_RPC_URL`.
