//! The server as a program. Settings come from the environment, see `mainnet/README.md`.

use std::net::SocketAddr;

use probex_server::api::App;
use probex_server::chain::Chain;
use probex_server::{Config, EvmChain, MemoryStore, Service, Settings, seed};

#[tokio::main]
async fn main() {
    if let Err(why) = run().await {
        eprintln!("not started: {why}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::from_env()?;
    let (exchange, first_block) = (config.exchange, config.first_block);
    let listen: SocketAddr = std::env::var("EXCHANGE_LISTEN").unwrap_or_else(|_| "127.0.0.1:8797".to_owned()).parse()?;
    let file = std::env::var("EXCHANGE_MARKETS").map_err(|_| "EXCHANGE_MARKETS is not set")?;
    let markets = std::fs::read_to_string(file).map_err(|_| "the market file cannot be read")?;
    let chain = EvmChain::start(config).await?;
    let (chain_id, usdc) = (chain.chain_id(), chain.usdc());
    let store = MemoryStore::default();
    let count = seed::load(&store, seed::read(&markets)?, chain.now().await?).await?;
    let service = Service::new(store, chain, Settings::new(chain_id, exchange, first_block), rand_id());
    let app = App::start(service, usdc);
    let listener = tokio::net::TcpListener::bind(listen).await?;
    println!("{count} markets on http://{listen}, chain {chain_id}. Orders are kept in memory only.");
    axum::serve(listener, app.router().into_make_service_with_connect_info::<SocketAddr>()).await?;
    Ok(())
}

/// Another number for every server that runs. The standard library seeds its hash maps at random.
fn rand_id() -> u32 {
    use std::hash::{BuildHasher, Hasher};
    let n = std::collections::hash_map::RandomState::new().build_hasher().finish();
    u32::try_from(n >> 32).unwrap_or(1)
}
