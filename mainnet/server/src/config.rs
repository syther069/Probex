use alloy::primitives::Address;
use alloy::signers::local::PrivateKeySigner;

/// Whether this server may run on Arc mainnet. Opening it is a reviewed change of this line, never a setting.
pub const MAINNET_OPEN: bool = false;
pub const ARC_MAINNET: u64 = 5042;

const RPC: &str = "EXCHANGE_RPC_URL";
const EXCHANGE: &str = "EXCHANGE_ADDRESS";
const FIRST: &str = "EXCHANGE_FIRST_BLOCK";
const KEY: &str = "EXCHANGE_OPERATOR_KEY";
const DATABASE: &str = "EXCHANGE_DATABASE_URL";
const REQUESTS: &str = "EXCHANGE_MARKET_REQUESTS";

/// Read from the environment of the server only. It has no `Debug`, so neither the key nor the addresses of the node and
/// the database, which can hold a password, end up in a log.
pub struct Config {
    pub rpc_url: String,
    pub exchange: Address,
    /// The block the exchange was made in.
    pub first_block: u64,
    pub operator: PrivateKeySigner,
    /// The address of the Postgres database. Without one everything is kept in memory.
    pub database: Option<String>,
    /// Whether the owner can add and hide markets with a signed request. Off unless it says "on".
    pub market_requests: bool,
}

/// Names the setting and never its value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConfigError {
    Missing(&'static str),
    Invalid(&'static str),
    MainnetClosed,
    /// Orders for real money must survive a restart.
    MainnetNeedsDatabase,
    NoExchange,
    /// The exchange was not made in this block, so its history would have a hole or be read for hours.
    OtherFirstBlock,
    NotOperator,
    /// The contract at this address hashes orders in another way than this server.
    OtherRules,
    Arc(crate::ChainError),
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing(name) => write!(f, "{name} is not set"),
            Self::Invalid(name) => write!(f, "{name} is not valid"),
            Self::MainnetClosed => f.write_str("Arc mainnet is closed: MAINNET_OPEN in config.rs is false"),
            Self::MainnetNeedsDatabase => {
                write!(f, "{DATABASE} is not set, and on Arc mainnet orders are never kept in memory only")
            }
            Self::NoExchange => write!(f, "there is no contract at {EXCHANGE}"),
            Self::OtherFirstBlock => write!(f, "the exchange was not made in the block of {FIRST}"),
            Self::NotOperator => write!(f, "the wallet of {KEY} may not send matches to this exchange"),
            Self::OtherRules => write!(f, "the contract at {EXCHANGE} does not have the rules of this server"),
            Self::Arc(e) => e.fmt(f),
        }
    }
}
impl std::error::Error for ConfigError {}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::read(|name| std::env::var(name).ok())
    }

    pub fn read(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let given = |name| get(name).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let text = |name: &'static str| given(name).ok_or(ConfigError::Missing(name));
        Ok(Self {
            rpc_url: text(RPC)?,
            exchange: text(EXCHANGE)?.parse().map_err(|_| ConfigError::Invalid(EXCHANGE))?,
            first_block: text(FIRST)?.parse().map_err(|_| ConfigError::Invalid(FIRST))?,
            operator: text(KEY)?.parse().map_err(|_| ConfigError::Invalid(KEY))?,
            database: given(DATABASE),
            market_requests: match given(REQUESTS).as_deref() {
                Some("on") => true,
                None | Some("off") => false,
                Some(_) => return Err(ConfigError::Invalid(REQUESTS)),
            },
        })
    }
}

/// Every start goes through here first.
pub fn check_network(chain_id: u64, mainnet_open: bool, has_database: bool) -> Result<(), ConfigError> {
    match chain_id {
        ARC_MAINNET if !mainnet_open => Err(ConfigError::MainnetClosed),
        ARC_MAINNET if !has_database => Err(ConfigError::MainnetNeedsDatabase),
        _ => Ok(()),
    }
}
