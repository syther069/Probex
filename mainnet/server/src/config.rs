use std::collections::BTreeSet;
use std::net::{Ipv4Addr, SocketAddr};

use alloy::primitives::{Address, B256, keccak256};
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
const WALLETS: &str = "EXCHANGE_WALLETS";
const SECRET: &str = "EXCHANGE_SITE_SECRET";
const CLOSE: &str = "EXCHANGE_CLOSE_ORDERS_BEFORE";
const LISTEN: &str = "EXCHANGE_LISTEN";
const PORT: &str = "PORT";

/// Whose orders are taken and matched. Everything else is open to every wallet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Wallets {
    Everyone,
    Only(BTreeSet<Address>),
}

impl Wallets {
    /// "everyone", or addresses with commas between them. `None` for anything else, also when one part is wrong.
    pub fn read(text: &str) -> Option<Self> {
        if text == "everyone" {
            return Some(Self::Everyone);
        }
        text.split(',').map(|part| part.trim().parse().ok()).collect::<Option<_>>().map(Self::Only)
    }

    pub fn may_trade(&self, wallet: &Address) -> bool {
        match self {
            Self::Everyone => true,
            Self::Only(list) => list.contains(wallet),
        }
    }

    /// `None` for everyone.
    pub fn count(&self) -> Option<usize> {
        match self {
            Self::Everyone => None,
            Self::Only(list) => Some(list.len()),
        }
    }
}

impl std::fmt::Display for Wallets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.count() {
            None => f.write_str("Everyone may trade"),
            Some(1) => f.write_str("1 wallet may trade"),
            Some(n) => write!(f, "{n} wallets may trade"),
        }
    }
}

/// What our website shows with every request. Only its hash is kept, and it has no `Debug`.
#[derive(Clone)]
pub struct Secret(B256);

impl Secret {
    /// `None` when it is too short to be safe, or has characters that cannot be in a header.
    pub fn read(text: &str) -> Option<Self> {
        let good = text.len() >= 32 && text.bytes().all(|b| b.is_ascii_graphic());
        good.then(|| Self(keccak256(text)))
    }

    /// Takes the same time whatever is wrong with the other one.
    pub fn is(&self, other: &[u8]) -> bool {
        self.0.iter().zip(keccak256(other)).fold(0, |different, (a, b)| different | (a ^ b)) == 0
    }
}

/// Read from the environment of the server only. It has no `Debug`, so neither the key nor the addresses of the node and
/// the database, which can hold a password, end up in a log.
#[derive(Clone)]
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
    /// `None` when nothing was said. Then everyone may trade, but Arc mainnet refuses to start.
    pub wallets: Option<Wallets>,
    /// Without one the server answers everybody. Arc mainnet refuses that too.
    pub site_secret: Option<Secret>,
    /// After the database was put back: every waiting order from before this moment is closed at the start.
    pub close_orders_before: Option<u64>,
    pub listen: SocketAddr,
    /// A host gave it a port. Such a host may pause it while no request is open.
    pub hosted: bool,
}

/// Names the setting and never its value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConfigError {
    Missing(&'static str),
    Invalid(&'static str),
    MainnetClosed,
    /// Something that may be left out on a private chain. Orders for real money must survive a restart, and nothing is ever
    /// open to everybody because a setting was forgotten.
    MainnetNeeds(&'static str),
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
            Self::MainnetNeeds(name) => write!(f, "{name} is not set, and on Arc mainnet the server does not run without it"),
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
        let port = given(PORT);
        let listen = match &port {
            // The host decides, so this wins over the address below. Reached from everywhere, so the secret must be there.
            Some(port) => {
                text(SECRET)?;
                let port = port.parse().ok().filter(|port| *port != 0).ok_or(ConfigError::Invalid(PORT))?;
                SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))
            }
            None => match given(LISTEN) {
                Some(address) => address.parse().map_err(|_| ConfigError::Invalid(LISTEN))?,
                None => SocketAddr::from((Ipv4Addr::LOCALHOST, 8_797)),
            },
        };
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
            wallets: given(WALLETS).map(|text| Wallets::read(&text).ok_or(ConfigError::Invalid(WALLETS))).transpose()?,
            site_secret: given(SECRET).map(|text| Secret::read(&text).ok_or(ConfigError::Invalid(SECRET))).transpose()?,
            close_orders_before: given(CLOSE).map(|text| text.parse().map_err(|_| ConfigError::Invalid(CLOSE))).transpose()?,
            listen,
            hosted: port.is_some(),
        })
    }
}

/// Every start goes through here first.
pub fn check_network(chain_id: u64, mainnet_open: bool, config: &Config) -> Result<(), ConfigError> {
    if chain_id != ARC_MAINNET {
        return Ok(());
    }
    if !mainnet_open {
        return Err(ConfigError::MainnetClosed);
    }
    let needed =
        [(DATABASE, config.database.is_some()), (WALLETS, config.wallets.is_some()), (SECRET, config.site_secret.is_some())];
    needed.into_iter().find(|(_, there)| !there).map_or(Ok(()), |(name, _)| Err(ConfigError::MainnetNeeds(name)))
}
