//! The rules against `test/exchange/examples.json`, the same file the contract is tested with.
use std::str::FromStr;

use alloy_primitives::{Address, B256, U256, keccak256};
use probex_core::{
    LAUNCH_FEE_BPS, LOT, Market, Order, SolStruct, Terms, Waiting, domain, market_id, match_order, order_digest, order_hash,
    signer_of,
};
use serde_json::Value;
use signing::sign;

mod signing {
    use alloy_primitives::{B256, U256};
    use k256::ecdsa::SigningKey;

    pub fn sign(key: u64, digest: B256) -> Vec<u8> {
        let key = SigningKey::from_bytes(&U256::from(key).to_be_bytes::<32>().into()).expect("a test key");
        let (sig, recovery) = key.sign_prehash_recoverable(digest.as_slice()).expect("signs");
        let mut out = sig.to_bytes().to_vec();
        out.push(27 + recovery.to_byte());
        out
    }
}

fn file() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../test/exchange/examples.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the examples")).expect("valid JSON")
}
fn n(v: &Value) -> u128 {
    v.as_u64().expect("a whole number").into()
}
fn small<T: TryFrom<u128>>(v: &Value) -> T {
    T::try_from(n(v)).ok().expect("in range")
}
fn hash(v: &Value) -> B256 {
    B256::from_str(v.as_str().expect("a hash")).expect("a hash")
}
fn address(v: &Value) -> Address {
    v.as_str().expect("an address").parse().expect("an address")
}
fn list(v: &Value) -> &Vec<Value> {
    v.as_array().expect("a list")
}

fn market(file: &Value) -> Market {
    let m = &file["market"];
    Market {
        termsHash: hash(&m["termsHash"]),
        tradingEnds: small(&m["tradingEnds"]),
        closeTime: small(&m["closeTime"]),
        cancelTime: small(&m["cancelTime"]),
        disputeWindow: small(&m["disputeWindow"]),
        bond: n(&m["bond"]),
        feeBps: small(&m["feeBps"]),
    }
}

fn order(file: &Value, market: B256, o: &Value) -> Order {
    Order {
        wallet: address(&file["wallets"][usize::try_from(n(&o["by"])).expect("small")]),
        marketId: market,
        buy: o["buy"].as_bool().expect("true or false"),
        yes: o["yes"].as_bool().expect("true or false"),
        priceCents: small(&o["priceCents"]),
        amount: n(&o["amount"]),
        maxFeeBps: small(&o["maxFeeBps"]),
        expiry: small(&o["expiry"]),
        epoch: small(&o["epoch"]),
        salt: U256::from(n(&o["salt"])),
    }
}

#[test]
fn the_types_and_the_market_have_the_same_hashes() {
    let file = file();
    assert_eq!(n(&file["lot"]), LOT);
    assert_eq!(keccak256(Order::eip712_encode_type().as_bytes()), hash(&file["typeHashes"]["Order"]));
    assert_eq!(keccak256(Market::eip712_encode_type().as_bytes()), hash(&file["typeHashes"]["Market"]));
    assert_eq!(market(&file).eip712_hash_struct(), hash(&file["market"]["id"]));
}

fn terms(file: &Value) -> Terms {
    let text = |key: &str| file["terms"][key].as_str().expect("a text").to_owned();
    Terms {
        category: text("category"),
        question: text("question"),
        rule: text("rule"),
        if_unclear: text("ifUnclear"),
        source_name: text("sourceName"),
        source_url: text("sourceUrl"),
    }
}

#[test]
fn the_words_of_a_market_have_the_same_hash() {
    let file = file();
    let good = terms(&file);
    assert_eq!(good.text(), file["terms"]["text"].as_str().expect("a text"));
    assert_eq!((good.hash(), good.problem()), (hash(&file["terms"]["hash"]), None));
    // A second line could pretend to be the next part.
    for bad in ["", " x", "x\nRule: y", "x\u{2028}y", &"x".repeat(301)] {
        assert!(Terms { question: bad.to_owned(), ..good.clone() }.problem().is_some(), "{bad:?}");
    }
    for bad in ["http://a.example", "javascript:x", "https://a b"] {
        assert!(Terms { source_url: bad.to_owned(), ..good.clone() }.problem().is_some(), "{bad:?}");
    }
    assert!(Terms { category: "all".into(), ..good }.problem().is_some());
}

#[test]
fn every_example_gives_the_same_hashes_signers_fills_fees_and_balances() {
    let file = file();
    let domain = domain(small(&file["domain"]["chainId"]), address(&file["domain"]["verifyingContract"]));
    let (mut fills_seen, mut fills_at_launch_fee) = (0, 0);
    for case in list(&file["cases"]) {
        let name = case["name"].as_str().expect("a name");
        let limit = n(&case["limit"]);
        let fee_bps = small(&case["feeBps"]);
        let id = market_id(&Market { feeBps: fee_bps, ..market(&file) });
        assert_eq!(id, hash(&case["marketId"]), "{name}");
        let mut usdc: Vec<i128> = list(&case["startUsdc"]).iter().map(|v| i128::try_from(n(v)).expect("fits")).collect();
        let mut tokens = vec![[0i128; 2]; usdc.len()];
        let (mut pairs, mut fees) = (0u128, 0u128);
        let mut waiting: Vec<Waiting> = Vec::new();
        let who = |i: usize| usize::try_from(n(&case["orders"][i]["by"])).expect("small");
        for (i, step) in list(&case["steps"]).iter().enumerate() {
            let taker = order(&file, id, &case["orders"][i]);
            assert_eq!(order_hash(&taker), hash(&case["orders"][i]["hash"]), "{name}");
            let digest = order_digest(&taker, &domain);
            assert_eq!(digest, hash(&case["orders"][i]["digest"]), "{name}");
            let key = file["keys"][who(i)].as_u64().expect("a key");
            assert_eq!(signer_of(digest, &sign(key, digest)), Some(taker.wallet), "{name}");

            let fills = match_order(&taker, taker.amount, &waiting, fee_bps, limit - pairs);
            let expected = list(&step["fills"]);
            assert_eq!(fills.len(), expected.len(), "{name}, order {i}");
            let mut left = taker.amount;
            for (f, e) in fills.iter().zip(expected) {
                let maker = &waiting[f.waiting];
                let at = usize::try_from(maker.seq).expect("small");
                assert_eq!(
                    (at as u128, f.amount, u128::from(maker.order.priceCents)),
                    (n(&e["maker"]), n(&e["amount"]), n(&e["priceCents"])),
                    "{name}, order {i}"
                );
                assert_eq!(
                    (f.taker_usdc, f.maker_usdc, f.fee),
                    (n(&e["takerUsdc"]), n(&e["makerUsdc"]), n(&e["fee"])),
                    "{name}, order {i}"
                );
                let signed = |x: u128| i128::try_from(x).expect("fits");
                let (t, m) = (who(i), who(at));
                let way = |buy: bool| if buy { 1 } else { -1 };
                usdc[t] -= way(taker.buy) * signed(f.taker_usdc) + signed(f.fee);
                usdc[m] -= way(maker.order.buy) * signed(f.maker_usdc);
                tokens[t][usize::from(!taker.yes)] += way(taker.buy) * signed(f.amount);
                tokens[m][usize::from(!maker.order.yes)] += way(maker.order.buy) * signed(f.amount);
                if taker.yes != maker.order.yes {
                    pairs = if taker.buy { pairs + f.amount } else { pairs - f.amount };
                }
                fees += f.fee;
                left -= f.amount;
                waiting[f.waiting].left -= f.amount;
                fills_seen += 1;
                fills_at_launch_fee += u32::from(fee_bps == LAUNCH_FEE_BPS);
            }
            waiting.push(Waiting { order: taker, left, seq: i as u64 });
        }
        let end = &case["end"];
        for i in 0..usdc.len() {
            assert_eq!(usdc[i], i128::try_from(n(&end["usdc"][i])).expect("fits"), "{name}");
            assert_eq!(tokens[i], [&end["yes"][i], &end["no"][i]].map(|v| i128::try_from(n(v)).expect("fits")), "{name}");
        }
        assert_eq!((pairs, fees), (n(&end["pairs"]), n(&end["fees"])), "{name}");
    }
    assert!(fills_seen > 40 && fills_at_launch_fee > 20, "{fills_seen}, {fills_at_launch_fee}");
}

/// The contract refuses these too, so none of them may get onto the list.
#[test]
fn only_one_form_of_a_signature_counts() {
    let digest = B256::repeat_byte(3);
    let good = sign(1001, digest);
    let wallet = signer_of(digest, &good).expect("signed");
    assert_ne!(signer_of(B256::repeat_byte(4), &good), Some(wallet));
    // The same signature written the other way round: n - s, and the other last byte.
    let n = U256::from_str("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141").expect("a number");
    let mut twin = good.clone();
    twin[32..64].copy_from_slice(&(n - U256::from_be_slice(&good[32..64])).to_be_bytes::<32>());
    twin[64] = 55 - good[64];
    assert_eq!(signer_of(digest, &twin), None);
    for bad in [&good[..64], &[], &[good.as_slice(), &[0]].concat(), &[&good[..64], &[good[64] - 27]].concat(), &[0; 65]] {
        assert_eq!(signer_of(digest, bad), None);
    }
}
