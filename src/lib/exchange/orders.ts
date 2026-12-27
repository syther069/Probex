/**
 * Placing and cancelling an order from the browser: a limited USDC permission when it is needed, one signature, and the answer
 * of the exchange. The site's own server is the only one that is asked (`/api/exchange`).
 */
import { UserRejectedRequestError, type Address, type Chain, type Hex, type PublicClient, type WalletClient } from 'viem';
import { USDC_ABI } from '@/lib/usdc';
import { PlainError } from '@/lib/v2-trade-ui';
import { exchangeMessage, UNAVAILABLE } from './messages';
import { mostItTakes, type Side } from './trade';
import { CANCEL_TYPES, ORDER_TYPES, orderDomain, orderHash, readMarket, readOrder, readRules, readWallet, type ExchangeMarket, type ExchangeOrder, type ExchangeRules, type OrderView, type WalletView } from './types';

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
export const fetchOrder = async (hash: Hex): Promise<OrderView> => readOrder(await ask(`orders/${hash}`));

export type PlaceStep = 'checking' | 'approving' | 'confirming' | 'signing' | 'placing';
export type Clients = { chain: Chain; publicClient: PublicClient; walletClient: WalletClient; account: Address };

/** 128 random bits: enough that two orders of a wallet are never the same. */
const newSalt = (): bigint => crypto.getRandomValues(new Uint8Array(16)).reduce((n, byte) => n << 8n | BigInt(byte), 0n);
const rejected = (error: unknown): boolean => {
  for (let e = error as { name?: string; code?: number; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e instanceof UserRejectedRequestError || e.code === 4001 || e.name === 'UserRejectedRequestError') return true;
  }
  return false;
};

/** Signs only on the chain the page is for. The rules say which contract; on the real network that address belongs into the code. */
function checkRules(rules: ExchangeRules, { chain }: Pick<Clients, 'chain'>, local: boolean): void {
  if (rules.chainId !== chain.id || !local) throw new PlainError('The exchange is not on the network of this page. Nothing was signed.');
}

export async function placeOrder(clients: Clients, { market, rules, side, tokens, cents, local, onStep }: {
  market: Pick<ExchangeMarket, 'id' | 'feeBps' | 'tradingEnds'>; rules: ExchangeRules; side: Side; tokens: bigint; cents: number; local: boolean; onStep: (step: PlaceStep) => void;
}): Promise<{ hash: Hex; order: OrderView | null }> {
  const { chain, publicClient, walletClient, account } = clients;
  onStep('checking');
  checkRules(rules, clients, local);
  const wallet = await fetchWallet(account, market.id);
  let approvedNow = false;
  if (side.buy) {
    // Exactly what the waiting orders and this one can take, never an unlimited permission.
    const need = wallet.needed + mostItTakes(tokens, cents, market.feeBps);
    if (need > wallet.usdc) throw new ExchangeError('not_enough_usdc');
    if (need > wallet.approved) {
      onStep('approving');
      try {
        const hash = await walletClient.writeContract({ address: rules.usdc, abi: USDC_ABI, functionName: 'approve', args: [rules.exchange, need], account, chain });
        onStep('confirming');
        const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
        if (receipt.status !== 'success') throw new PlainError('The USDC permission did not go through. No order was placed.');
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
    signature = await walletClient.signTypedData({ account, domain: orderDomain(rules), types: ORDER_TYPES, primaryType: 'Order', message: order });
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
    if (error instanceof ExchangeError && !/unavailable/.test(error.code)) throw error;
    // No answer does not mean no order. The hash is known here, so ask for it before saying anything.
    const order = await fetchOrder(hash).catch(() => null);
    if (order) return { hash, order };
    throw new PlainError('The exchange did not answer, so it is not known whether your order was placed. Look at your orders on this page before you try again.');
  }
}

/** Takes an order off the list. The signature costs nothing. */
export async function cancelOrder(clients: Clients, { rules, hash, local }: { rules: ExchangeRules; hash: Hex; local: boolean }): Promise<string> {
  checkRules(rules, clients, local);
  let signature: Hex;
  try {
    signature = await clients.walletClient.signTypedData({ account: clients.account, domain: orderDomain(rules), types: CANCEL_TYPES, primaryType: 'Cancel', message: { orderHash: hash } });
  } catch (error) {
    throw rejected(error) ? new PlainError('You did not sign, so your order still waits.') : error;
  }
  const { result } = await ask(`orders/${hash}/cancel`, { signature }) as { result: string };
  if (result === 'cancelled') return 'Your order is cancelled.';
  if (result === 'match_under_way') return 'Too late for a part: a match with this order was already on its way to Arc. The rest is cancelled.';
  return result === 'filled' ? 'Your order was already filled.' : 'Your order was already closed.';
}
