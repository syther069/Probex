//! What visitors write to us on the Support page. Our site passes it on and only the owner's console reads it.

use serde::{Deserialize, Serialize};

pub const KINDS: [&str; 5] = ["problem", "market", "money", "idea", "other"];
/// How many messages are taken in an hour from everybody together. It keeps a flood out of the database.
pub const MOST_AN_HOUR: i64 = 120;
/// The very same message again within this many seconds is one that was sent twice. It is kept once.
pub const SAME_FOR: i64 = 600;
/// How many the console gets, the newest ones.
pub const MOST_SHOWN: usize = 200;

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewMessage {
    pub kind: String,
    /// The network the page showed: `testnet` or `mainnet`.
    pub network: String,
    pub message: String,
    /// How we can answer. The visitor chooses whether and what.
    #[serde(default)]
    pub contact: String,
    /// What the visitor says their wallet is. Nobody checked it.
    #[serde(default)]
    pub wallet: String,
    /// The market or page it is about.
    #[serde(default)]
    pub link: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: i64,
    /// Seconds.
    pub at: i64,
    pub kind: String,
    pub network: String,
    pub message: String,
    pub contact: String,
    pub wallet: String,
    pub link: String,
    pub done: bool,
}

impl NewMessage {
    /// Cleaned up, or why it is refused. Lines stay in the message; everything else is one line.
    pub fn checked(self) -> Result<Self, &'static str> {
        let one = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
        let lines = |text: &str| -> String {
            text.trim().replace("\r\n", "\n").chars().filter(|c| *c == '\n' || *c == '\t' || !c.is_control()).collect()
        };
        let m = Self {
            kind: self.kind,
            network: self.network,
            message: lines(&self.message),
            contact: one(&self.contact),
            wallet: one(&self.wallet).to_lowercase(),
            link: one(&self.link),
        };
        if !KINDS.contains(&m.kind.as_str()) || !["testnet", "mainnet"].contains(&m.network.as_str()) {
            return Err("bad_kind");
        }
        let long = m.message.chars().count();
        if long < 10 {
            return Err("message_too_short");
        }
        if long > 4_000 || m.contact.chars().count() > 200 || m.link.chars().count() > 500 {
            return Err("message_too_long");
        }
        let address =
            m.wallet.strip_prefix("0x").is_some_and(|hex| hex.len() == 40 && hex.bytes().all(|b| b.is_ascii_hexdigit()));
        if !m.wallet.is_empty() && !address {
            return Err("bad_wallet");
        }
        Ok(m)
    }
}
