use alloy::primitives::Address;
use probex_server::config::{ARC_MAINNET, check_network};
use probex_server::{Config, ConfigError, MAINNET_OPEN};

const KEY: &str = "0x1111111111111111111111111111111111111111111111111111111111111111";

fn read(rpc: &str, exchange: &str, key: &str) -> Result<Config, ConfigError> {
    let all = [("EXCHANGE_RPC_URL", rpc), ("EXCHANGE_ADDRESS", exchange), ("EXCHANGE_OPERATOR_KEY", key)]
        .map(|(n, v)| (n, v.to_owned()));
    Config::read(|name| all.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()))
}

#[test]
fn arc_mainnet_is_closed_in_the_code() {
    const { assert!(!MAINNET_OPEN) };
    assert_eq!(check_network(ARC_MAINNET, MAINNET_OPEN), Err(ConfigError::MainnetClosed));
    assert_eq!(check_network(5_042_002, MAINNET_OPEN), Ok(()));
    assert_eq!(check_network(ARC_MAINNET, true), Ok(()));
}

#[test]
fn a_missing_or_wrong_setting_is_named_and_its_value_never_is() {
    let exchange = Address::repeat_byte(5).to_string();
    let Ok(good) = read("http://127.0.0.1:1", &exchange, KEY) else { panic!("complete") };
    assert_eq!(good.exchange, Address::repeat_byte(5));
    let why = |r: Result<Config, ConfigError>| r.err().expect("refused");
    assert_eq!(why(read(" ", &exchange, KEY)), ConfigError::Missing("EXCHANGE_RPC_URL"));
    assert_eq!(why(read("http://x", "0x12", KEY)), ConfigError::Invalid("EXCHANGE_ADDRESS"));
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
