use std::collections::HashMap;

use alloy::primitives::Address;
use probex_server::config::{ARC_MAINNET, check_network};
use probex_server::{Config, ConfigError, MAINNET_OPEN, Secret, Wallets};

const KEY: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";

const ANN: &str = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const BEN: &str = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const SECRET: &str = "a-test-secret-of-36-characters-12345";

fn read(rpc: &str, exchange: &str, key: &str) -> Result<Config, ConfigError> {
    read_from(rpc, exchange, "12", key)
}
fn read_from(rpc: &str, exchange: &str, first: &str, key: &str) -> Result<Config, ConfigError> {
    let names = ["EXCHANGE_RPC_URL", "EXCHANGE_ADDRESS", "EXCHANGE_FIRST_BLOCK", "EXCHANGE_OPERATOR_KEY"];
    let all: Vec<_> = names.into_iter().zip([rpc, exchange, first, key].map(str::to_owned)).collect();
    Config::read(|name| all.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()))
}

/// Everything a start on Arc mainnet needs, with some of it changed. An empty text is a setting that is not there.
fn mainnet(changes: &[(&str, &str)]) -> Result<Config, ConfigError> {
    let mut all: HashMap<String, String> = [
        ("EXCHANGE_RPC_URL", "http://x"),
        ("EXCHANGE_ADDRESS", ANN),
        ("EXCHANGE_FIRST_BLOCK", "1"),
        ("EXCHANGE_OPERATOR_KEY", KEY),
        ("EXCHANGE_DATABASE_URL", "postgres://a"),
        ("EXCHANGE_WALLETS", ANN),
        ("EXCHANGE_SITE_SECRET", SECRET),
    ]
    .map(|(n, v)| (n.to_owned(), v.to_owned()))
    .into();
    all.extend(changes.iter().map(|(n, v)| ((*n).to_owned(), (*v).to_owned())));
    Config::read(|name| all.get(name).cloned())
}
fn start(changes: &[(&str, &str)], open: bool) -> Result<(), ConfigError> {
    check_network(ARC_MAINNET, open, &mainnet(changes)?)
}

#[test]
fn arc_mainnet_is_open_in_the_code_and_can_be_closed_there() {
    const { assert!(MAINNET_OPEN) };
    assert_eq!(start(&[], MAINNET_OPEN), Ok(()));
    assert_eq!(start(&[], false), Err(ConfigError::MainnetClosed));
}

#[test]
fn arc_mainnet_needs_a_database_a_list_and_a_secret_and_a_private_chain_none_of_them() {
    let names = ["EXCHANGE_DATABASE_URL", "EXCHANGE_WALLETS", "EXCHANGE_SITE_SECRET"];
    for name in names {
        for nothing in ["", " \t"] {
            assert_eq!(start(&[(name, nothing)], true), Err(ConfigError::MainnetNeeds(name)));
        }
    }
    let Ok(bare) = mainnet(&names.map(|n| (n, ""))) else { panic!("complete") };
    assert!(bare.database.is_none() && bare.wallets.is_none() && bare.site_secret.is_none());
    assert_eq!(check_network(31_337, false, &bare), Ok(()));
}

#[test]
fn the_list_of_wallets_is_right_as_a_whole_or_there_is_no_start() {
    let list = |text: &str| mainnet(&[("EXCHANGE_WALLETS", text)]).map(|c| c.wallets.expect("set"));
    let (small, large) = (ANN.to_lowercase(), ANN.to_uppercase().replace("0X", "0x"));
    let only = |n: usize, text: &str| {
        let wallets = list(text).expect("right");
        assert!(wallets.may_trade(&ANN.parse().expect("an address")) && !wallets.may_trade(&Address::ZERO));
        assert_eq!(wallets.count(), Some(n), "{text}");
        wallets.to_string()
    };
    assert_eq!(only(1, &small), "1 wallet may trade");
    assert_eq!(only(1, &format!("{small},{large},{ANN}")), "1 wallet may trade");
    assert_eq!(only(2, &format!(" {large} , {BEN} ")), "2 wallets may trade");
    assert_eq!((list("everyone"), Wallets::Everyone.to_string().as_str()), (Ok(Wallets::Everyone), "Everyone may trade"));
    for wrong in [
        &format!("everyone,{ANN}"),
        &format!("{ANN},everyone"),
        &format!("{ANN},"),
        &format!("{ANN},,{BEN}"),
        &format!("{ANN} {BEN}"),
        &format!("{ANN},{}", &BEN[..41]),
        "Everyone",
        "*",
        ",",
    ] {
        assert_eq!(list(wrong), Err(ConfigError::Invalid("EXCHANGE_WALLETS")), "{wrong}");
    }
}

#[test]
fn a_secret_is_long_and_never_shown() {
    let with = |text: &str| mainnet(&[("EXCHANGE_SITE_SECRET", text)]).map(|c| c.site_secret.is_some());
    assert_eq!((with(SECRET), with(&SECRET[..32])), (Ok(true), Ok(true)));
    for wrong in [&SECRET[..31], "a secret with spaces, which is long enough", "ein-geheimnis-mit-einem-\u{fc}-darin-und-lang"] {
        let e = with(wrong).expect_err("refused");
        assert_eq!(e, ConfigError::Invalid("EXCHANGE_SITE_SECRET"));
        assert!(!format!("{e} {e:?}").contains(&wrong[..8]));
    }
    let secret = Secret::read(SECRET).expect("good");
    assert!(secret.is(SECRET.as_bytes()));
    for other in ["", &SECRET[1..], &SECRET[..35], &SECRET.to_uppercase(), &format!("{SECRET}x"), &format!("{SECRET} ")] {
        assert!(!secret.is(other.as_bytes()), "{other}");
    }
}

#[test]
fn a_missing_or_wrong_setting_is_named_and_its_value_never_is() {
    let exchange = Address::repeat_byte(5).to_string();
    let Ok(good) = read("http://127.0.0.1:1", &exchange, KEY) else { panic!("complete") };
    assert_eq!((good.exchange, good.first_block), (Address::repeat_byte(5), 12));
    let why = |r: Result<Config, ConfigError>| r.err().expect("refused");
    assert_eq!(why(read(" ", &exchange, KEY)), ConfigError::Missing("EXCHANGE_RPC_URL"));
    assert_eq!(why(read("http://x", "0x12", KEY)), ConfigError::Invalid("EXCHANGE_ADDRESS"));
    assert_eq!(why(read_from("http://x", &exchange, "", KEY)), ConfigError::Missing("EXCHANGE_FIRST_BLOCK"));
    assert_eq!(why(read_from("http://x", &exchange, "-1", KEY)), ConfigError::Invalid("EXCHANGE_FIRST_BLOCK"));
    let wrong = "0x1111hidden";
    let e = why(read("http://x", &exchange, wrong));
    assert_eq!(e, ConfigError::Invalid("EXCHANGE_OPERATOR_KEY"));
    assert!(!format!("{e} {e:?}").contains("hidden"));
}

#[tokio::test]
async fn an_error_never_shows_the_address_of_the_node_or_the_key() {
    let Ok(config) = read("http://user:hidden@127.0.0.1:1/secret-path", &Address::repeat_byte(5).to_string(), KEY) else {
        panic!("complete")
    };
    let e = probex_server::EvmChain::start(config).await.err().expect("nobody listens there");
    let text = format!("{e} {e:?}");
    for part in ["hidden", "secret", "127.0.0.1", "1111"] {
        assert!(!text.contains(part), "{text}");
    }
}

#[test]
fn requests_for_markets_are_off_unless_the_setting_says_on() {
    let with =
        |value: Option<&str>| mainnet(&[("EXCHANGE_MARKET_REQUESTS", value.unwrap_or_default())]).map(|c| c.market_requests);
    assert_eq!([with(None), with(Some("")), with(Some("off")), with(Some("on"))], [Ok(false), Ok(false), Ok(false), Ok(true)]);
    assert_eq!(with(Some("yes")), Err(ConfigError::Invalid("EXCHANGE_MARKET_REQUESTS")));
}

#[test]
fn the_moment_for_closing_orders_is_a_whole_number_of_seconds() {
    let with = |text: &str| mainnet(&[("EXCHANGE_CLOSE_ORDERS_BEFORE", text)]).map(|c| c.close_orders_before);
    assert_eq!((with(""), with(" 1800000000 ")), (Ok(None), Ok(Some(1_800_000_000))));
    for wrong in ["now", "yes", "-1", "2027-01-05", "1e9", "18446744073709551616"] {
        assert_eq!(with(wrong), Err(ConfigError::Invalid("EXCHANGE_CLOSE_ORDERS_BEFORE")), "{wrong}");
    }
}

#[test]
fn the_port_of_a_host_counts_first_and_is_never_open_without_the_secret() {
    let with = |changes: &[(&str, &str)]| mainnet(changes).map(|c| (c.listen.to_string(), c.hosted));
    let at = |address: &str, hosted: bool| Ok((address.to_owned(), hosted));
    assert_eq!(with(&[]), at("127.0.0.1:8797", false));
    assert_eq!(with(&[("EXCHANGE_LISTEN", "127.0.0.1:8798")]), at("127.0.0.1:8798", false));
    assert_eq!(with(&[("PORT", "80")]), at("0.0.0.0:80", true));
    assert_eq!(with(&[("PORT", " 3000 "), ("EXCHANGE_LISTEN", "0.0.0.0:10000")]), at("0.0.0.0:3000", true));
    for wrong in ["0", "65536", "-1", "http", "127.0.0.1:80"] {
        assert_eq!(with(&[("PORT", wrong)]), Err(ConfigError::Invalid("PORT")), "{wrong}");
    }
    assert_eq!(with(&[("EXCHANGE_LISTEN", "8798")]), Err(ConfigError::Invalid("EXCHANGE_LISTEN")));
    assert_eq!(with(&[("PORT", "80"), ("EXCHANGE_SITE_SECRET", "")]), Err(ConfigError::Missing("EXCHANGE_SITE_SECRET")));
}
