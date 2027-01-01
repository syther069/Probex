/**
 * Placing and cancelling an order from the browser: a limited USDC permission when it is needed, one signature, and the answer
 * of the exchange. The site's own server is the only one that is asked (`/api/exchange`).
 */
import { parseAbi, UserRejectedRequestError, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from 'viem';
import { USDC_ABI } from '@/lib/usdc';
import { PlainError } from '@/lib/v2-trade-ui';
import { exchangeMessage, UNAVAILABLE } from './messages';
import { mostItTakes, type Side } from './trade';
import { amountText } from './words';
import { CANCEL_TYPES, ORDER_TYPES, orderDomain, orderHash, readMarket, readOrder, readPortfolio, readRules, readTraders, readWallet, type ExchangeMarket, type ExchangeOrder, type ExchangePortfolio, type ExchangeRules, type OrderView, type WalletView } from './types';

export class ExchangeError extends PlainError {
  constructor(readonly code: string) { super(exchangeMessage(code)); }
}

async function ask(path: string, body?: unknown): Promise<unknown> {
  let response: Response; let json: unknown;
  try {
    response = await fetch(`/api/exchange/${path}`, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    json = await response.json();
  } catch {
    throw new PlainError(UNAVAILABLE);
  }
  if (response.ok) return json;
  const code = (json as { error?: unknown } | null)?.error;
  throw new ExchangeError(typeof code === 'string' ? code : 'unavailable');
}

export const fetchRules = async (): Promise<ExchangeRules> => readRules(await ask('rules'));
export const fetchMarket = async (id: Hex): Promise<ExchangeMarket> => readMarket(await ask(`markets/${id}`));
export const fetchWallet = async (wallet: Address, id: Hex): Promise<WalletView> => readWallet(await ask(`wallets/${wallet}/markets/${id}`));
export const fetchPortfolio = async (wallet: Address): Promise<ExchangePortfolio> => readPortfolio(await ask(`wallets/${wallet}/portfolio`));
export const fetchTraders = async (id: Hex): Promise<Address[]> => readTraders(await ask(`markets/${id}/traders`));
export const fetchOrder = async (hash: Hex): Promise<OrderView> => readOrder(await ask(`orders/${hash}`));

export type PlaceStep = 'checking' | 'approving' | 'confirming' | 'signing' | 'placing';
/** The wallet, and what the site itself knows: chain, exchange and USDC. The server is never asked for these three. */
export type Clients = { chain: Chain; exchange: Address | null; usdc: Address; publicClient: PublicClient; walletClient: WalletClient; account: Address };

/** 128 random bits: enough that two orders of a wallet are never the same. */
const newSalt = (): bigint => crypto.getRandomValues(new Uint8Array(16)).reduce((n, byte) => n << 8n | BigInt(byte), 0n);
/** The person said no in the wallet. */
export const rejected = (error: unknown): boolean => {
  for (let e = error as { name?: string; code?: number; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e instanceof UserRejectedRequestError || e.code === 4001 || e.name === 'UserRejectedRequestError') return true;
  }
  return false;
};

export const INSTEAD = 'Your wallet sent something else in its place, so this did not happen.';
/**
 * Waits for this transaction. A wallet can cancel or replace one that waits, and viem then gives the receipt of the other one,
 * which went through. Only the same call at another fee is still ours. Null: not known yet.
 */
export async function confirmed(publicClient: PublicClient, hash: Hex): Promise<{ result: 'success' | 'reverted' | 'instead'; hash: Hex } | null> {
  let instead = false;
  try {
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000, onReplaced: ({ reason }) => { instead = reason !== 'repriced'; } });
    return { result: instead ? 'instead' : receipt.status, hash: receipt.transactionHash ?? hash };
  } catch {
    return null;
  }
}

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

/** The exchange of this site. Without an address in its code nothing is signed and nothing is sent. */
export function siteExchange({ exchange }: Pick<Clients, 'exchange'>): Address {
  if (!exchange) throw new PlainError('The exchange is not open yet. Nothing was signed.');
  return exchange;
}

/** The server must be for the same chain, exchange and USDC as this site. */
export function checkRules(rules: ExchangeRules, clients: Clients): void {
  if (rules.chainId !== clients.chain.id || !same(rules.exchange, siteExchange(clients)) || !same(rules.usdc, clients.usdc)) {
    throw new PlainError('The exchange server is not for the network of this page. Nothing was signed.');
  }
}

export async function placeOrder(clients: Clients, { market, rules, side, tokens, cents, allowFor, onStep }: {
  market: Pick<ExchangeMarket, 'id' | 'feeBps' | 'tradingEnds'>; rules: ExchangeRules; side: Side; tokens: bigint; cents: number; /** What this order and the next ones take, so several need one permission. */ allowFor?: bigint; onStep: (step: PlaceStep) => void;
}): Promise<{ hash: Hex; order: OrderView | null }> {
  const { chain, usdc, publicClient, walletClient, account } = clients;
  const exchange = siteExchange(clients);
  onStep('checking');
  checkRules(rules, clients);
  const wallet = await fetchWallet(account, market.id);
  let approvedNow = false;
  if (side.buy) {
    // Exactly what the waiting orders and this one can take, never an unlimited permission.
    const own = mostItTakes(tokens, cents, market.feeBps);
    const need = wallet.needed + (allowFor !== undefined && allowFor > own ? allowFor : own);
    if (need > wallet.usdc) throw new ExchangeError('not_enough_usdc');
    if (need > wallet.approved) {
      onStep('approving');
      try {
        const hash = await walletClient.writeContract({ address: usdc, abi: USDC_ABI, functionName: 'approve', args: [exchange, need], account, chain });
        onStep('confirming');
        const sent = await confirmed(publicClient, hash);
        if (!sent) throw new PlainError('Arc has not confirmed the USDC permission yet. No order was placed. Try again in a minute.');
        if (sent.result === 'instead') throw new PlainError(`${INSTEAD} No order was placed.`);
        if (sent.result !== 'success') throw new PlainError('The USDC permission did not go through. No order was placed.');
        approvedNow = true;
      } catch (error) {
        throw rejected(error) ? new PlainError('You did not give the USDC permission. No order was placed.') : error;
      }
    }
  }
  const order: ExchangeOrder = {
    wallet: account, marketId: market.id, ...side, priceCents: cents, amount: tokens, maxFeeBps: market.feeBps,
    expiry: BigInt(market.tradingEnds), epoch: wallet.epoch, salt: newSalt(),
  };
  onStep('signing');
  let signature: Hex;
  try {
    signature = await walletClient.signTypedData({ account, domain: orderDomain({ chainId: chain.id, exchange }), types: ORDER_TYPES, primaryType: 'Order', message: order });
  } catch (error) {
    throw rejected(error) ? new PlainError(`You did not sign the order, so nothing was placed.${approvedNow ? ' The USDC permission stays until you use or change it.' : ''}`) : error;
  }
  onStep('placing');
  const hash = orderHash(order);
  const body = {
    order: { ...order, amount: String(order.amount), expiry: Number(order.expiry), epoch: String(order.epoch), salt: String(order.salt) }, signature,
  };
  try {
    const answer = await ask('orders', body) as { order?: unknown };
    return { hash, order: answer.order ? readOrder(answer.order) : null };
  } catch (error) {
    if (error instanceof ExchangeError && !/unavailable/.test(error.code)) throw error.code === 'not_invited' && approvedNow ? new PlainError(`${error.message} The USDC permission you just gave stays until you use or change it.`) : error;
    // No answer does not mean no order. The hash is known here, so ask for it before saying anything.
    const order = await fetchOrder(hash).catch(() => null);
    if (order) return { hash, order };
    throw new PlainError('The exchange did not answer, so it is not known whether your order was placed. Look at your orders on this page before you try again.');
  }
}

/** Asks our server to take an order off its list. The signature costs nothing. */
export async function cancelOrder(clients: Clients, hash: Hex): Promise<string> {
  const domain = orderDomain({ chainId: clients.chain.id, exchange: siteExchange(clients) });
  let signature: Hex;
  try {
    signature = await clients.walletClient.signTypedData({ account: clients.account, domain, types: CANCEL_TYPES, primaryType: 'Cancel', message: { orderHash: hash } });
  } catch (error) {
    throw rejected(error) ? new PlainError('You did not sign, so your order still waits.') : error;
  }
  const { result } = await ask(`orders/${hash}/cancel`, { signature }) as { result: string };
  if (result === 'cancelled') return 'Your order is cancelled.';
  if (result === 'match_under_way') return 'Too late for a part: a match with this order was already on its way to Arc. The rest is cancelled.';
  return result === 'filled' ? 'Your order was already filled.' : 'Your order was already closed.';
}

/** What a wallet can do on the exchange itself, without our server (src/contracts/exchange). */
const EXCHANGE_ABI = parseAbi([
  'struct Order { address wallet; bytes32 marketId; bool buy; bool yes; uint8 priceCents; uint128 amount; uint16 maxFeeBps; uint64 expiry; uint64 epoch; uint256 salt; }',
  'function cancelOrder(Order order)',
  'function cancelAllOrders()',
  'function sendUnpaid(address wallet)',
  'function merge(bytes32 marketId, uint128 amount)',
]);
type Call = { functionName: 'merge'; args: [Hex, bigint] } | { functionName: 'cancelOrder'; args: [ExchangeOrder] } | { functionName: 'cancelAllOrders'; args: [] } | { functionName: 'sendUnpaid'; args: [Address] };

/** Tries the call, asks the wallet to send it, and waits until Arc has done it. Returns only then. */
async function onArc(clients: Clients, call: Call, refused: string): Promise<void> {
  const { chain, publicClient, walletClient, account } = clients;
  const exchange = siteExchange(clients);
  // An address without a contract takes every transaction and does nothing.
  const code = await publicClient.getCode({ address: exchange }).catch(() => { throw new PlainError('Arc does not answer right now. Nothing was sent. Try again in a moment.'); });
  if (!code || code === '0x') throw new PlainError('There is no exchange at its address on this network. Nothing was sent.');
  const request = { address: exchange, abi: EXCHANGE_ABI, ...call, account, chain } as Parameters<WalletClient['writeContract']>[0];
  try {
    await publicClient.simulateContract(request as Parameters<PublicClient['simulateContract']>[0]);
  } catch {
    throw new PlainError(refused);
  }
  let hash: Hex;
  try {
    hash = await walletClient.writeContract(request);
  } catch (error) {
    throw rejected(error) ? new PlainError('You did not confirm it in your wallet, so nothing changed.') : error;
  }
  const sent = await confirmed(publicClient, hash);
  if (!sent) throw new PlainError('Arc has not confirmed it yet, so it is not known yet whether it went through. Look at this page again in a minute.');
  if (sent.result === 'instead') throw new PlainError(INSTEAD);
  if (sent.result !== 'success') throw new PlainError('The transaction did not go through on Arc. Nothing changed.');
}
const NOT_TAKEN = 'Arc would not accept this right now. Nothing was sent. Try again in a moment.';

/** Cancels an order on Arc. It holds whatever our server does. */
export async function cancelOnArc(clients: Clients, o: OrderView): Promise<string> {
  const order: ExchangeOrder = {
    wallet: o.wallet, marketId: o.market, buy: o.buy, yes: o.yes, priceCents: o.priceCents, amount: o.amount, maxFeeBps: o.maxFeeBps, expiry: BigInt(o.expiry), epoch: o.epoch, salt: o.salt,
  };
  // With one other value it would cancel an order that does not exist, and this one would go on.
  if (orderHash(order) !== o.hash || !same(o.wallet, clients.account)) throw new PlainError('This order could not be checked, so nothing was sent. "Cancel all on Arc" always works.');
  await onArc(clients, { functionName: 'cancelOrder', args: [order] }, NOT_TAKEN);
  // Asking also makes the server look at Arc and take the order off its list.
  const now = await fetchOrder(o.hash).catch(() => null);
  if (now?.state === 'done') return 'Your order was already filled before the cancel arrived.';
  return now && now.filled > 0n ? 'The rest of your order is cancelled on Arc. What was matched before stays.' : 'Your order is cancelled on Arc.';
}

/** Cancels every order the wallet signed until now, in every market. Needs nothing from our server. */
export async function cancelAllOnArc(clients: Clients): Promise<string> {
  await onArc(clients, { functionName: 'cancelAllOrders', args: [] }, NOT_TAKEN);
  return 'Every order you signed until now is cancelled on Arc. What was matched before stays.';
}

/** Turns the wallet's own YES and NO of one market, the same number of each, back into USDC. Possible until the result is final. */
export async function mergePairs(clients: Clients, market: Hex, amount: bigint): Promise<string> {
  await onArc(clients, { functionName: 'merge', args: [market, amount] }, 'Arc would not accept this. The result is already final, or you no longer hold that many of both. Nothing was sent.');
  return `${amountText(amount, 'USDC')} went to your wallet for ${amountText(amount, 'YES')} and ${amountText(amount, 'NO')}.`;
}

/** Asks the exchange to send again what USDC refused before. It can only go to this wallet. */
export async function sendHeld(clients: Clients): Promise<string> {
  await onArc(clients, { functionName: 'sendUnpaid', args: [clients.account] }, 'USDC still refuses payments to this wallet. The exchange goes on keeping the amount for you.');
  return 'The payment was sent to your wallet.';
}
