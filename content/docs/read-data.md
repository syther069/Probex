:::planned There is no public API yet
We do not offer a supported API with versions and guarantees. Reading from Arc is the safe way to build on Probex. The site's own routes are listed below, and they can change without notice.
:::

## Read from Arc

This lists every market from the factory and prints its question. It needs no key.

```ts
import { createPublicClient, hexToString, http, parseAbi } from 'viem';

const client = createPublicClient({ transport: http('https://rpc.testnet.arc.io') });
const factory = '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2';

const markets = await client.readContract({
  address: factory,
  abi: parseAbi(['function allMarkets() view returns (address[])']),
  functionName: 'allMarkets',
});

for (const address of markets) {
  const data = await client.readContract({
    address,
    abi: parseAbi(['function ancillaryData() view returns (bytes)']),
    functionName: 'ancillaryData',
  });
  console.log(address, JSON.parse(hexToString(data)).question);
}
```

See the [contract reference](/docs/contract-reference) for more functions.

## Routes the website uses

They answer with JSON, and only for reading. Please do not build something important on them.

:::table
Route | Gives you
`/api/markets` | The markets on the Markets page
`/api/v2/markets?limit=50&offset=0` | Markets with their contract details
`/api/v2/markets/{id}` | One market
`/api/v2/markets/{id}/oracle` | Its settlement events
`/api/v2/markets/{id}/proof` | Its recorded events, to check against Arc
`/api/markets/{id}/signals` | Its AI forecasts
`/api/v2/deployments` | The contract addresses the site uses
`/api/v2/protocol/health` | Whether the site's copy of Arc is up to date
:::

Example:

```bash
curl "https://arc-signal.xyz/api/v2/markets?limit=5"
```

## A proper public API

It is one of the ideas on our [Roadmap](/docs/roadmap), under Exploring. If you want to build something, tell us what you need on the [Support](/support) page. That helps us decide.
