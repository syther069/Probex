# Deployment records

Each file is written by a script after it has read the contract back from Arc.

| File | What it is |
|---|---|
| [`arc-5042-exchange-opening.json`](arc-5042-exchange-opening.json) | **The live exchange on Arc mainnet:** address, roles, limits, first block and code hash |
| [`arc-5042-exchange-opening.source.json`](arc-5042-exchange-opening.source.json) | The compiler input of the same contract, for source verification |

The other records belong to contracts that take no new trades on mainnet, or to development networks. They are kept because the code still reads them. Do not send funds to an address from any of them.
