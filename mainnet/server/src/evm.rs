//! Arc itself, over JSON-RPC.

use std::collections::HashMap;
use std::sync::{PoisonError, RwLock};
use std::time::Duration;

use alloy::consensus::SignableTransaction;
use alloy::consensus::TxEip1559;
use alloy::eips::eip2718::Encodable2718;
use alloy::eips::{BlockId, BlockNumberOrTag};
use alloy::network::TxSignerSync;
use alloy::primitives::{Address, B256, Bytes, TxKind, U256, address, keccak256};
use alloy::providers::{Provider, ProviderBuilder, RootProvider};
use alloy::rpc::types::{Filter, Log, TransactionRequest};
use alloy::signers::local::PrivateKeySigner;
use alloy::sol;
use alloy::sol_types::{SolCall, SolEvent, SolEventInterface};
use alloy::transports::http::reqwest::{Client, Url, redirect::Policy};
use alloy::transports::{RpcError, TransportErrorKind};
use probex_core::{Exchange, Order, domain, order_digest};

use crate::chain::{
    Chain, ChainError, EventsError, Funds, LimitsNow, MarketNow, MarketStatus, MoneyNow, OnChain, Outcome, Tokens, Trial,
};
use crate::config::{Config, ConfigError, MAINNET_OPEN, check_network};
use crate::history::{Event, Match, What};
use crate::store::Signed;

sol! {
    interface Usdc {
        function balanceOf(address account) external view returns (uint256);
        function allowance(address owner, address spender) external view returns (uint256);
        function transfer(address to, uint256 value) external returns (bool);
        function transferFrom(address from, address to, uint256 value) external returns (bool);
    }
    /// Reads many things with one question. It is at the same address on Arc mainnet and on many other chains.
    interface Multicall3 {
        struct Call3 { address target; bool allowFailure; bytes callData; }
        struct Result { bool success; bytes returnData; }
        function aggregate3(Call3[] calldata calls) external payable returns (Result[] memory returnData);
        function getCurrentBlockTimestamp() external view returns (uint256 timestamp);
    }
    interface SmartWallet {
        function isValidSignature(bytes32 hash, bytes signature) external view returns (bytes4);
    }
}

/// A node that does not answer must not hold up a request. No answer is an unclear one, and the next round goes on.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
/// How long it waits before it asks again when the node says that it is asked too often. Our site gives up after 12 seconds.
const PAUSES: [Duration; 4] =
    [Duration::from_millis(150), Duration::from_millis(350), Duration::from_millis(800), Duration::from_millis(1_500)];
const MULTICALL: Address = address!("0xcA11bde05977b3631167028862bE2a173976CA11");
/// Markets in one question. Three calls each, far below what a node gives one question.
const AT_ONCE: usize = 100;
/// The gas the contract gives a smart wallet (`SIGNATURE_GAS`).
const SIGNATURE_GAS: u64 = 300_000;
/// Arc refuses a transaction above this.
const MOST_GAS: u64 = 16_777_216;
/// 20 times the usual price on Arc. A copy with a higher fee never goes past it.
const MOST_FEE_PER_GAS: u128 = 500_000_000_000;

pub struct EvmChain {
    /// Has open connections in it, so it is made again after a pause.
    provider: RwLock<RootProvider>,
    node: Url,
    operator: PrivateKeySigner,
    exchange: Address,
    usdc: Address,
    chain_id: u64,
    /// Whether `MULTICALL` is on this chain. A private one does not have it.
    multicall: bool,
}

type Answer<T> = Result<T, ChainError>;

fn connect(node: &Url) -> Answer<RootProvider> {
    let client = Client::builder().timeout(ANSWER_WITHIN).redirect(Policy::none()).build().map_err(|_| odd("the connection"))?;
    Ok(ProviderBuilder::default().connect_reqwest(client, node.clone()))
}

/// Whether the node only wants to be asked less often. The driver knows the codes that nodes use for it, Arc's -32005 too.
fn refused(e: &RpcError<TransportErrorKind>) -> EventsError {
    let too_often = match e {
        RpcError::ErrorResp(answer) => answer.is_retry_err(),
        RpcError::Transport(kind) => kind.is_retry_err(),
        _ => false,
    };
    if too_often { EventsError::TooOften } else { unclear(e).into() }
}

/// Asks again after a moment while the node says "too often". For questions only: nothing is ever sent twice here.
async fn patient<T, F: Future<Output = Result<T, RpcError<TransportErrorKind>>>>(
    ask: impl Fn() -> F,
) -> Result<T, RpcError<TransportErrorKind>> {
    for pause in PAUSES {
        match ask().await {
            Err(e) if matches!(refused(&e), EventsError::TooOften) => tokio::time::sleep(pause).await,
            answer => return answer,
        }
    }
    ask().await
}

/// Says what kind of thing went wrong. Never the message of the connection, which holds the address of the node.
fn unclear(e: &RpcError<TransportErrorKind>) -> ChainError {
    ChainError(match e {
        RpcError::ErrorResp(r) => format!("error {} from the node", r.code),
        _ => "no usable answer from the node".to_owned(),
    })
}

fn odd(what: &str) -> ChainError {
    ChainError(format!("{what} is not what was expected"))
}

fn whole(x: U256) -> Answer<u128> {
    u128::try_from(x).map_err(|_| odd("an amount"))
}

fn market_now(m: &Exchange::MarketState, paused: bool) -> Answer<MarketNow> {
    let status = match m.status {
        0 => MarketStatus::New,
        1 => MarketStatus::Open,
        2 | 3 => MarketStatus::Settling,
        4 => MarketStatus::Final(outcome(m.outcome)?),
        _ => return Err(odd("the state of a market")),
    };
    Ok(MarketNow { status, locked: m.locked, paused })
}

fn outcome(number: u8) -> Answer<Outcome> {
    match number {
        1 => Ok(Outcome::Yes),
        2 => Ok(Outcome::No),
        3 => Ok(Outcome::Cancelled),
        _ => Err(odd("a result")),
    }
}

/// An event in the words of this server.
fn what(log: &alloy::primitives::Log) -> Answer<What> {
    use Exchange::ExchangeEvents as E;
    let bad = |_| odd("an event");
    Ok(match E::decode_log(log).map_err(bad)?.data {
        E::Matched(m) => What::Matched(Match {
            market: m.marketId,
            maker: m.maker,
            taker: m.taker,
            maker_order: m.makerHash,
            taker_order: m.takerHash,
            maker_buys: m.makerBuys,
            maker_yes: m.makerYes,
            taker_buys: m.takerBuys,
            taker_yes: m.takerYes,
            cents: m.priceCents,
            amount: whole(m.amount)?,
            fee: whole(m.takerFee)?,
        }),
        E::Merged(m) => What::Merged { market: m.marketId, wallet: m.wallet, amount: whole(m.amount)? },
        E::PaidOut(p) => {
            What::PaidOut { market: p.marketId, wallet: p.wallet, yes: whole(p.yes)?, no: whole(p.no)?, usdc: whole(p.usdc)? }
        }
        E::PaymentHeld(p) => What::Held { wallet: p.wallet, usdc: whole(p.usdc)? },
        E::UnpaidSent(p) => What::Sent { wallet: p.wallet, usdc: whole(p.usdc)? },
        E::OrderCancelled(c) => What::Cancelled { order: c.orderHash },
        E::AllOrdersCancelled(c) => What::AllCancelled { wallet: c.wallet },
        E::OutcomeProposed(p) => What::Proposed { market: p.marketId, outcome: outcome(p.outcome)? },
        E::OutcomeDisputed(d) => What::Disputed { market: d.marketId },
        E::OutcomeFinal(f) => What::Final { market: f.marketId, outcome: outcome(f.outcome)? },
        E::BondLost(b) => What::BondLost { usdc: b.bond },
        E::FeesSent(f) => What::FeesSent { usdc: whole(f.usdc)? },
        E::TreasuryChanged(_) => return Err(odd("an event")),
    })
}

impl EvmChain {
    /// Connects, and refuses to start on a closed network, at a contract with other rules, or with a wallet that may not
    /// send matches.
    pub async fn start(config: Config) -> Result<Self, ConfigError> {
        let node: Url = config.rpc_url.parse().map_err(|_| ConfigError::Invalid("EXCHANGE_RPC_URL"))?;
        let provider = connect(&node).map_err(ConfigError::Arc)?;
        let arc = |e: RpcError<TransportErrorKind>| ConfigError::Arc(unclear(&e));
        let chain_id = patient(|| async { provider.get_chain_id().await }).await.map_err(arc)?;
        check_network(chain_id, MAINNET_OPEN, &config)?;
        if patient(|| async { provider.get_code_at(config.exchange).await }).await.map_err(arc)?.is_empty() {
            return Err(ConfigError::NoExchange);
        }
        let multicall = !patient(|| async { provider.get_code_at(MULTICALL).await }).await.map_err(arc)?.is_empty();
        let provider = RwLock::new(provider);
        let mut chain = Self {
            provider,
            node,
            operator: config.operator,
            exchange: config.exchange,
            usdc: Address::ZERO,
            chain_id,
            multicall,
        };
        // The contract and this server must agree on what users sign.
        let sample = Order {
            wallet: chain.operator.address(),
            marketId: B256::repeat_byte(1),
            buy: true,
            yes: false,
            priceCents: 37,
            amount: 1_230_000,
            maxFeeBps: 50,
            expiry: 1,
            epoch: 2,
            salt: U256::from(3),
        };
        let ours = order_digest(&sample, &domain(chain_id, chain.exchange));
        let theirs = chain.ask(&Exchange::digestOfCall { order: sample }).await.map_err(|_| ConfigError::OtherRules)?;
        if ours != theirs {
            return Err(ConfigError::OtherRules);
        }
        let role = keccak256("OPERATOR_ROLE");
        let operator = chain.operator.address();
        if !chain.ask(&Exchange::hasRoleCall { role, account: operator }).await.map_err(ConfigError::Arc)? {
            return Err(ConfigError::NotOperator);
        }
        // The constructor writes down the first treasury. A later start would leave out matches and nobody would see it.
        let made = || chain.logs(config.first_block, config.first_block, vec![Exchange::TreasuryChanged::SIGNATURE_HASH]);
        let mut first = made().await;
        for pause in PAUSES {
            if matches!(first, Err(EventsError::TooOften)) {
                tokio::time::sleep(pause).await;
                first = made().await;
            }
        }
        let first = first.map_err(|e| match e {
            EventsError::TooOften => ConfigError::Arc(ChainError("asked too often".to_owned())),
            EventsError::Other(e) => ConfigError::Arc(e),
        })?;
        if !first.iter().any(|l| l.log_decode::<Exchange::TreasuryChanged>().is_ok_and(|e| e.data().previous == Address::ZERO)) {
            return Err(ConfigError::OtherFirstBlock);
        }
        chain.usdc = chain.ask(&Exchange::usdcCall {}).await.map_err(ConfigError::Arc)?;
        Ok(chain)
    }

    fn provider(&self) -> RootProvider {
        self.provider.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub fn usdc(&self) -> Address {
        self.usdc
    }

    pub fn chain_id(&self) -> u64 {
        self.chain_id
    }

    async fn logs(&self, from: u64, to: u64, kinds: Vec<B256>) -> Result<Vec<Log>, EventsError> {
        // Arc's node refuses a question with more than ten kinds of events (measured 31 December 2026). So it is asked for all of
        // the exchange's, which are few, and the others are left out here.
        let filter = Filter::new().address(self.exchange).from_block(from).to_block(to);
        let mut logs = self.provider().get_logs(&filter).await.map_err(|e| refused(&e))?;
        logs.retain(|log| log.topic0().is_some_and(|kind| kinds.contains(kind)));
        Ok(logs)
    }

    /// Reads from the exchange.
    async fn ask<T: SolCall + Sync>(&self, call: &T) -> Answer<T::Return> {
        self.ask_at(self.exchange, call).await
    }

    async fn ask_at<T: SolCall + Sync>(&self, to: Address, call: &T) -> Answer<T::Return> {
        self.ask_in(BlockId::latest(), to, call).await
    }

    async fn ask_in<T: SolCall + Sync>(&self, block: BlockId, to: Address, call: &T) -> Answer<T::Return> {
        let request = TransactionRequest::default().to(to).input(call.abi_encode().into());
        let node = self.provider();
        let out = patient(|| async { node.call(request.clone()).block(block).await }).await.map_err(|e| unclear(&e))?;
        T::abi_decode_returns(&out).map_err(|_| odd(T::SIGNATURE))
    }

    /// Tries a call. A refusal of the contract is an answer, a connection problem is an error.
    async fn attempt(&self, request: TransactionRequest) -> Answer<Result<Bytes, Bytes>> {
        let node = self.provider();
        match patient(|| async { node.call(request.clone()).await }).await {
            Ok(out) => Ok(Ok(out)),
            Err(RpcError::ErrorResp(e)) => match e.as_revert_data() {
                Some(data) => Ok(Err(data)),
                // Some nodes leave the data out when it is empty.
                None if e.code == 3 || e.message.contains("revert") => Ok(Err(Bytes::new())),
                None => Err(unclear(&RpcError::ErrorResp(e))),
            },
            Err(e) => Err(unclear(&e)),
        }
    }
}

impl Chain for EvmChain {
    fn after_pause(&self) {
        if let Ok(new) = connect(&self.node) {
            *self.provider.write().unwrap_or_else(PoisonError::into_inner) = new;
        }
    }

    fn operator(&self) -> Address {
        self.operator.address()
    }

    async fn now(&self) -> Answer<u64> {
        let node = self.provider();
        let newest = patient(|| async { node.get_block_by_number(BlockNumberOrTag::Latest).await });
        let block = newest.await.map_err(|e| unclear(&e))?;
        Ok(block.ok_or_else(|| odd("the newest block"))?.header.timestamp)
    }

    async fn order(&self, hash: B256, wallet: Address) -> Answer<OnChain> {
        let filled = self.ask(&Exchange::filledCall { orderHash: hash }).await?;
        let epoch = self.ask(&Exchange::epochOfCall { wallet }).await?;
        Ok(OnChain { filled: if filled == U256::MAX { None } else { Some(whole(filled)?) }, epoch })
    }

    async fn market(&self, id: B256) -> Answer<MarketNow> {
        let m = self.ask(&Exchange::marketCall { marketId: id }).await?;
        let paused = self.ask(&Exchange::pausedCall {}).await? || self.ask(&Exchange::marketPausedCall { marketId: id }).await?;
        market_now(&m, paused)
    }

    async fn markets(&self, ids: &[B256]) -> Answer<(u64, Vec<MarketNow>)> {
        if !self.multicall {
            let now = self.now().await?;
            let mut out = Vec::with_capacity(ids.len());
            for id in ids {
                out.push(self.market(*id).await?);
            }
            return Ok((now, out));
        }
        let (mut now, mut out) = (0, Vec::with_capacity(ids.len()));
        // Also without a market: the time is asked for.
        for some in ids.chunks(AT_ONCE).chain(ids.is_empty().then_some(ids)) {
            let call = |target, call: Vec<u8>| Multicall3::Call3 { target, allowFailure: false, callData: call.into() };
            let mut calls = vec![
                call(MULTICALL, Multicall3::getCurrentBlockTimestampCall {}.abi_encode()),
                call(self.exchange, Exchange::pausedCall {}.abi_encode()),
            ];
            for id in some {
                calls.push(call(self.exchange, Exchange::marketCall { marketId: *id }.abi_encode()));
                calls.push(call(self.exchange, Exchange::marketPausedCall { marketId: *id }.abi_encode()));
            }
            let count = calls.len();
            let answers = self.ask_at(MULTICALL, &Multicall3::aggregate3Call { calls }).await?;
            if answers.len() != count || answers.iter().any(|a| !a.success) {
                return Err(odd("the answer about all markets"));
            }
            let bad = |_| odd("the answer about all markets");
            let time = Multicall3::getCurrentBlockTimestampCall::abi_decode_returns(&answers[0].returnData).map_err(bad)?;
            now = u64::try_from(time).map_err(|_| odd("the time"))?;
            let all = Exchange::pausedCall::abi_decode_returns(&answers[1].returnData).map_err(bad)?;
            for pair in answers[2..].chunks_exact(2) {
                let m = Exchange::marketCall::abi_decode_returns(&pair[0].returnData).map_err(bad)?;
                let one = Exchange::marketPausedCall::abi_decode_returns(&pair[1].returnData).map_err(bad)?;
                out.push(market_now(&m, all || one)?);
            }
        }
        Ok((now, out))
    }

    async fn limits(&self) -> Answer<LimitsNow> {
        let l = self.ask(&Exchange::limitsCall {}).await?;
        let total_locked = whole(self.ask(&Exchange::totalLockedCall {}).await?)?;
        Ok(LimitsNow { order: l.order, market: l.market, total: l.total, total_locked })
    }

    async fn tokens(&self, market: B256, wallet: Address) -> Answer<Tokens> {
        let p = self.ask(&Exchange::positionsCall { marketId: market, wallet }).await?;
        Ok(Tokens { yes: p.yes, no: p.no })
    }

    async fn funds(&self, wallet: Address) -> Answer<Funds> {
        let usdc = self.ask_at(self.usdc, &Usdc::balanceOfCall { account: wallet }).await?;
        let approved = self.ask_at(self.usdc, &Usdc::allowanceCall { owner: wallet, spender: self.exchange }).await?;
        // Unlimited approvals are larger than any amount here.
        let most = |x: U256| u128::try_from(x).unwrap_or(u128::MAX);
        Ok(Funds { usdc: most(usdc), approved: most(approved) })
    }

    async fn usdc_works(&self) -> Answer<bool> {
        // A transfer of nothing from the exchange to itself. Circle's USDC refuses even that while it is paused.
        let call = Usdc::transferCall { to: self.exchange, value: U256::ZERO };
        let request = TransactionRequest::default().from(self.exchange).to(self.usdc).input(call.abi_encode().into());
        Ok(self.attempt(request).await?.is_ok())
    }

    async fn can_pay(&self, wallet: Address, usdc: u128) -> Answer<bool> {
        let call = Usdc::transferFromCall { from: wallet, to: self.exchange, value: U256::from(usdc) };
        let request = TransactionRequest::default().from(self.exchange).to(self.usdc).input(call.abi_encode().into());
        Ok(match self.attempt(request).await? {
            Ok(out) => Usdc::transferFromCall::abi_decode_returns(&out).unwrap_or(false),
            Err(_) => false,
        })
    }

    async fn smart_wallet_signed(&self, wallet: Address, digest: B256, signature: &Bytes) -> Answer<bool> {
        let node = self.provider();
        if patient(|| async { node.get_code_at(wallet).await }).await.map_err(|e| unclear(&e))?.is_empty() {
            return Ok(false);
        }
        let call = SmartWallet::isValidSignatureCall { hash: digest, signature: signature.clone() };
        let request = TransactionRequest::default()
            .from(self.exchange)
            .to(wallet)
            .gas_limit(SIGNATURE_GAS + 100_000)
            .input(call.abi_encode().into());
        // Any failure, running out of gas included, is a no: the contract would say the same.
        let answer = match patient(|| async { node.call(request.clone()).await }).await {
            Ok(out) => out,
            // "Too often" says nothing about the signature.
            Err(e) if matches!(refused(&e), EventsError::TooOften) => return Err(unclear(&e)),
            Err(RpcError::ErrorResp(_)) => return Ok(false),
            Err(e) => return Err(unclear(&e)),
        };
        let mut yes = [0u8; 32];
        yes[..4].copy_from_slice(&SmartWallet::isValidSignatureCall::SELECTOR);
        Ok(answer.get(..32) == Some(&yes[..]))
    }

    async fn is_proposer(&self, wallet: Address) -> Answer<bool> {
        self.ask(&Exchange::hasRoleCall { role: keccak256("PROPOSER_ROLE"), account: wallet }).await
    }

    async fn try_call(&self, call: &Bytes) -> Answer<Trial> {
        let request = TransactionRequest::default()
            .from(self.operator.address())
            .to(self.exchange)
            .gas_limit(MOST_GAS)
            .input(call.clone().into());
        Ok(match self.attempt(request).await? {
            Ok(_) => Trial::Works,
            Err(why) => Trial::Reverts(why),
        })
    }

    async fn next_nonce(&self) -> Answer<u64> {
        let (node, operator) = (self.provider(), self.operator.address());
        let done = patient(|| async { node.get_transaction_count(operator).block_id(BlockId::latest()).await });
        done.await.map_err(|e| unclear(&e))
    }

    async fn sign(&self, call: &Bytes, nonce: u64, above: Option<u128>) -> Answer<Signed> {
        let request = TransactionRequest::default().from(self.operator.address()).to(self.exchange).input(call.clone().into());
        // A copy may not estimate any more, for example when the first one was just mined. It then gets the most Arc allows.
        let node = self.provider();
        let gas = match patient(|| async { node.estimate_gas(request.clone()).await }).await {
            Ok(gas) => (gas + gas / 4).min(MOST_GAS),
            Err(_) if above.is_some() => MOST_GAS,
            Err(e) => return Err(unclear(&e)),
        };
        let fees = patient(|| async { node.estimate_eip1559_fees().await }).await.map_err(|e| unclear(&e))?;
        let raise = |fee: u128| fee + fee / 4 + 1;
        let fee_per_gas = above.map_or(0, raise).max(fees.max_fee_per_gas).min(MOST_FEE_PER_GAS);
        let tip = above.map_or(0, |old| raise(old).min(fee_per_gas)).max(fees.max_priority_fee_per_gas).min(fee_per_gas);
        let mut tx = TxEip1559 {
            chain_id: self.chain_id,
            nonce,
            gas_limit: gas,
            max_fee_per_gas: fee_per_gas,
            max_priority_fee_per_gas: tip,
            to: TxKind::Call(self.exchange),
            value: U256::ZERO,
            access_list: Default::default(),
            input: call.clone(),
        };
        let signature = self.operator.sign_transaction_sync(&mut tx).map_err(|_| odd("the operator key"))?;
        let signed = tx.into_signed(signature);
        Ok(Signed { hash: *signed.hash(), raw: signed.encoded_2718().into(), fee_per_gas })
    }

    async fn unpaid(&self, wallet: Address) -> Answer<u128> {
        whole(self.ask(&Exchange::unpaidCall { wallet }).await?)
    }

    async fn money(&self) -> Answer<MoneyNow> {
        let block = BlockId::number(self.head().await?);
        let held = self.ask_in(block, self.usdc, &Usdc::balanceOfCall { account: self.exchange }).await?;
        Ok(MoneyNow {
            held: whole(held)?,
            locked: whole(self.ask_in(block, self.exchange, &Exchange::totalLockedCall {}).await?)?,
            bonds: whole(self.ask_in(block, self.exchange, &Exchange::totalBondsCall {}).await?)?,
            kept: whole(self.ask_in(block, self.exchange, &Exchange::totalUnpaidCall {}).await?)?,
            fees: whole(self.ask_in(block, self.exchange, &Exchange::feesOwedCall {}).await?)?,
        })
    }

    async fn head(&self) -> Answer<u64> {
        let node = self.provider();
        patient(|| async { node.get_block_number().await }).await.map_err(|e| unclear(&e))
    }

    async fn events(&self, from: u64, to: u64) -> Result<Vec<Event>, EventsError> {
        let kinds = vec![
            Exchange::Matched::SIGNATURE_HASH,
            Exchange::Merged::SIGNATURE_HASH,
            Exchange::PaidOut::SIGNATURE_HASH,
            Exchange::PaymentHeld::SIGNATURE_HASH,
            Exchange::UnpaidSent::SIGNATURE_HASH,
            Exchange::OrderCancelled::SIGNATURE_HASH,
            Exchange::AllOrdersCancelled::SIGNATURE_HASH,
            Exchange::OutcomeProposed::SIGNATURE_HASH,
            Exchange::OutcomeDisputed::SIGNATURE_HASH,
            Exchange::OutcomeFinal::SIGNATURE_HASH,
            Exchange::BondLost::SIGNATURE_HASH,
            Exchange::FeesSent::SIGNATURE_HASH,
        ];
        let mut out = Vec::new();
        let mut times = HashMap::new();
        for log in self.logs(from, to, kinds).await? {
            let (Some(block), Some(index), Some(tx)) = (log.block_number, log.log_index, log.transaction_hash) else {
                return Err(odd("an event").into());
            };
            if !(from..=to).contains(&block) || log.address() != self.exchange || log.removed {
                return Err(odd("an event").into());
            }
            let at = match (log.block_timestamp, times.get(&block)) {
                (Some(at), _) | (None, Some(&at)) => at,
                (None, None) => {
                    // Not every node puts the time into the event.
                    let found = self.provider().get_block_by_number(block.into()).await.map_err(|e| refused(&e))?;
                    let at = found.ok_or_else(|| odd("the block of an event"))?.header.timestamp;
                    times.insert(block, at);
                    at
                }
            };
            out.push(Event { block, index, at, tx, what: what(&log.inner)? });
        }
        out.sort_unstable_by_key(|e| (e.block, e.index));
        Ok(out)
    }

    async fn send(&self, raw: &Bytes) -> Answer<()> {
        self.provider().send_raw_transaction(raw).await.map(|_| ()).map_err(|e| unclear(&e))
    }
}
