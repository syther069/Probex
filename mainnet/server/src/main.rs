//! The server as a program. Settings come from the environment, see `mainnet/README.md`.

use std::net::SocketAddr;

use probex_server::api::{App, Ended};
use probex_server::chain::Chain;
use probex_server::signal::stop_signal;
use probex_server::{Config, EvmChain, MemoryStore, PgStore, Service, Settings, Store, Wallets, seed};

#[tokio::main]
async fn main() {
    if let Err(why) = run().await {
        eprintln!("not started: {why}");
        std::process::exit(1);
    }
}

type Outcome = Result<(), Box<dyn std::error::Error>>;

async fn run() -> Outcome {
    // Heard from the first moment on. One that comes before the server is ready ends it as soon as it is.
    let stop = stop_signal()?;
    let config = Config::from_env()?;
    let chain = EvmChain::start(config.clone()).await?;
    match &config.database {
        Some(url) => {
            let store = PgStore::open(url, chain.chain_id(), config.exchange).await?;
            serve(store, "Markets and orders are kept in the database.", chain, &config, stop).await
        }
        None => {
            let warning =
                "EXCHANGE_DATABASE_URL is not set: markets and orders are kept IN MEMORY ONLY and are gone when this ends.";
            serve(MemoryStore::default(), warning, chain, &config, stop).await
        }
    }
}

async fn serve<S: Store + 'static>(
    store: S,
    kept: &str,
    chain: EvmChain,
    config: &Config,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Outcome {
    // Only a private chain gets here without the setting, see `check_network`.
    let wallets = config.wallets.clone().unwrap_or(Wallets::Everyone);
    println!("{wallets}.\n{kept}");
    let listen: SocketAddr = std::env::var("EXCHANGE_LISTEN").unwrap_or_else(|_| "127.0.0.1:8797".to_owned()).parse()?;
    if let Ok(file) = std::env::var("EXCHANGE_MARKETS") {
        let markets = std::fs::read_to_string(file).map_err(|_| "the file of EXCHANGE_MARKETS cannot be read")?;
        let count = seed::load(&store, seed::read(&markets)?, chain.now().await?).await?;
        println!("{count} markets in the file.");
    }
    let count = store.all_markets().await?.len();
    let usdc = chain.usdc();
    let settings = Settings {
        market_requests: config.market_requests,
        ..Settings::new(chain.chain_id(), config.exchange, config.first_block)
    };
    let service = Service::new(store, chain, settings, rand_id()).only_for(wallets);
    // Before the app starts, because it matches what it finds at once.
    if let Some(moment) = config.close_orders_before {
        let closed = service.close_orders_before(moment).await?;
        println!("EXCHANGE_CLOSE_ORDERS_BEFORE: {closed} waiting orders from before {moment} were closed.");
    }
    let app = App::start_for(service, usdc, config.site_secret.clone());
    let listener = tokio::net::TcpListener::bind(listen).await?;
    println!("{count} markets on http://{listen}, chain {}.", settings.chain_id);
    println!(
        "{}",
        match app.serve(listener, stop).await? {
            Ended::Clean => "Ended. Nothing is under way.",
            Ended::UnderWay => "Ended. A transaction is under way, and the next server goes on with it.",
            Ended::Unknown => "Ended without knowing whether a transaction is under way. The next server finds out.",
        }
    );
    Ok(())
}

/// Another number for every server that runs. The standard library seeds its hash maps at random.
fn rand_id() -> u32 {
    use std::hash::{BuildHasher, Hasher};
    let n = std::collections::hash_map::RandomState::new().build_hasher().finish();
    u32::try_from(n >> 32).unwrap_or(1)
}
