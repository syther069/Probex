use alloy_primitives::{B256, keccak256};

/// What a market is about, in words. Its text is hashed into the market id, so nobody can change it after the first order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terms {
    /// One of `CATEGORIES`.
    pub category: String,
    pub question: String,
    /// When YES wins and when NO wins.
    pub rule: String,
    pub if_unclear: String,
    pub source_name: String,
    pub source_url: String,
}

pub const CATEGORIES: [&str; 6] = ["crypto", "economics", "politics", "sports", "technology", "culture"];

impl Terms {
    /// The exact text that is hashed. Every part is one line, so two different markets can never have the same text.
    pub fn text(&self) -> String {
        format!(
            "Probex market terms, version 1\nCategory: {}\nQuestion: {}\nRule: {}\nIf unclear: {}\nSource: {}\nSource address: {}",
            self.category, self.question, self.rule, self.if_unclear, self.source_name, self.source_url
        )
    }

    pub fn hash(&self) -> B256 {
        keccak256(self.text())
    }

    /// Why these terms cannot be used, or `None`.
    pub fn problem(&self) -> Option<&'static str> {
        let parts = [
            (&self.question, 300),
            (&self.rule, 2_000),
            (&self.if_unclear, 1_000),
            (&self.source_name, 100),
            (&self.source_url, 500),
        ];
        if !CATEGORIES.contains(&self.category.as_str()) {
            return Some("the category is not known");
        }
        if parts.iter().any(|(text, most)| text.is_empty() || text.trim() != *text || text.chars().count() > *most) {
            return Some("a text is empty, too long, or starts or ends with a space");
        }
        if parts.iter().any(|(text, _)| text.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}')) {
            return Some("a text has more than one line");
        }
        if !self.source_url.starts_with("https://") || self.source_url.contains(char::is_whitespace) {
            return Some("the source address does not start with https://");
        }
        None
    }
}
