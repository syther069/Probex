use alloy::primitives::Address;
use probex_server::config::{ARC_MAINNET, check_network};
use probex_server::{Config, ConfigError, MAINNET_OPEN};

const KEY: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";

fn read(rpc: &str, exchange: &str, key: &str) -> Result<Config, ConfigError> {
    read_from(rpc, exchange, "12", key)
}
fn read_from(rpc: &str, exchange: &str, first: &str, key: &str) -> Result<Config, ConfigError> {
    let names = ["EXCHANGE_RPC_URL", "EXCHANGE_ADDRESS", "EXCHANGE_FIRST_BLOCK", "EXCHANGE_OPERATOR_KEY"];
    let all: Vec<_> = names.into_iter().zip([rpc, exchange, first, key].map(str::to_owned)).collect();
    Config::read(|name| all.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()))
}

#[test]
fn arc_mainnet_is_closed_in_the_code() {
    const { assert!(!MAINNET_OPEN) };
    for has_database in [true, false] {
        assert_eq!(check_network(ARC_MAINNET, MAINNET_OPEN, has_database), Err(ConfigError::MainnetClosed));
        assert_eq!(check_network(5_042_002, MAINNET_OPEN, has_database), Ok(()));
    }
}

#[test]
fn arc_mainnet_never_runs_with_orders_in_memory_only() {
    assert_eq!(check_network(ARC_MAINNET, true, false), Err(ConfigError::MainnetNeedsDatabase));
    assert_eq!(check_network(ARC_MAINNET, true, true), Ok(()));
    let with = |url: &'static str| {
        let all = [("EXCHANGE_RPC_URL", "x"), ("EXCHANGE_FIRST_BLOCK", "1"), ("EXCHANGE_OPERATOR_KEY", KEY)];
        let exchange = Address::repeat_byte(5).to_string();
        let get = move |name: &str| match name {
            "EXCHANGE_ADDRESS" => Some(exchange.clone()),
            "EXCHANGE_DATABASE_URL" => Some(url.to_owned()),
            _ => all.iter().find(|(n, _)| *n == name).map(|(_, v)| (*v).to_owned()),
        };
        let Ok(config) = Config::read(get) else { panic!("complete") };
        config.database
    };
    assert_eq!((with(" \t"), with(" postgres://a ")), (None, Some("postgres://a".to_owned())));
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
    let with = |value: Option<&str>| {
        let exchange = Address::repeat_byte(5).to_string();
        let value = value.map(str::to_owned);
        Config::read(move |name| match name {
            "EXCHANGE_MARKET_REQUESTS" => value.clone(),
            "EXCHANGE_DATABASE_URL" => None,
            "EXCHANGE_ADDRESS" => Some(exchange.clone()),
            "EXCHANGE_FIRST_BLOCK" => Some("1".to_owned()),
            _ => Some(KEY.to_owned()),
        })
        .map(|c| c.market_requests)
    };
    assert_eq!([with(None), with(Some("")), with(Some("off")), with(Some("on"))], [Ok(false), Ok(false), Ok(false), Ok(true)]);
    assert_eq!(with(Some("yes")), Err(ConfigError::Invalid("EXCHANGE_MARKET_REQUESTS")));
}
