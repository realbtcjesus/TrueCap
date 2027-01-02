# TrueCap

**Live site: https://truecap.net**

TrueCap is a crypto market-cap site in the style of CoinMarketCap. It lists about 1,330 coins (every coin worth at least $1M in CoinPaprika's top 2,000) and includes **XBT** (the BLAKE2b proof-of-work chain that split from BTC at block 961,632) with its **full on-chain supply**.

CoinMarketCap and CoinGecko don't list XBT at all, and the site that does (CoinCarp) shows about 20,067 coins in circulation instead of about 20.1 million, so its market cap is about 1,000× too low. TrueCap works out XBT's price and supply itself.

It's plain Node.js 18 or newer, with no packages to install and no outside charting library.

---

## What's on the site

### The coin list
- About 1,330 coins ranked by market cap, with XBT ranked among them: the top 250 in full (live prices, stored history, own descriptions), and the rest as the "listed tier" (see below).
- Price, 1h / 24h / 7d change, market cap, 24h volume, circulating supply (with a bar showing how much of the maximum exists so far), and a 7-day mini-chart.
- Click a column heading to sort. The search box searches by name or ticker.
- **Watchlist:** click ☆ on any coin, then use the **★ Watchlist** tab. It's saved in the visitor's browser.
- A header bar shows the total market cap, 24h volume, and BTC / ETH / XBT dominance.

### The XBT page
- **Price** is the volume-weighted average across XBT's markets:
  - **NonKYC** (listed there as XBT since Dec 1, 2026; previously BTCB2. Both names work): USDT and BTC pairs
  - **PyBLØCK Exchange**: a small swap desk. Its site calls XBT "BTC" and the SHA-256 chain "SPM". TrueCap shows its market as XBT/SPM and uses the most recent swap price, which includes its 1.5% fee.
  - **NeoxEX / Neoxa Exchange** (BTCB2): **paused since Nov 29, 2026**, when the exchange reported a breach and its prices became distorted. Its markets are still listed, marked "Paused", but aren't used for the price. To resume, set `"paused": false` for it in `config.json`.
  - **SafeTrade** (XBT): USDT, USDC and BTC pairs. SafeTrade blocks requests from cloud servers, so it usually shows "offline" on the live site. It's well under 1% of volume.
  - **Kiloexchange**: a Lightning swap pool between XBT and SPM (its site calls XBT "BTC"). TrueCap uses the pool's price after the latest swap and its 24h volume.
  - **LazSwap**: peer-to-peer atomic swaps. TrueCap uses the XBT/SPM swaps its network has seen: the latest swap's price and the XBT swapped in 24h. LazSwap's own "market price" comes from TrueCap, so it isn't used. Checked every 5 minutes, because the data is large.
  - **AlphaSwap**: an order-book exchange with XBT/USDT and XBT/SPM pairs. It calls XBT "BTC_KNOTS". Its own test trades are left out.
  - **Paperclip Bridge**: a Lightning bridge between XBT and SPM. It's shown, but not counted: its rate is NonKYC's price, so counting it would count NonKYC twice.
  - **Kiloswap** isn't a price source: it moves XBT between on-chain and Lightning at 1:1. It's listed under "Buy, sell & swap".
  - A market with no trades in the last 24 hours is shown with its last price, marked "Not counted", until it trades again.
  - Pairs quoted in BTC or SPM (the SHA-256 chain), XMR or NEOX are converted to USD with CoinGecko prices.
  - A market more than 25% away from the volume-weighted middle price is left out and marked "Excluded". The middle is weighted by volume so markets that barely trade can't outvote the ones where most XBT trades.
- **Supply** is exact: the current XBT block height comes from a block explorer, trying **mempool.kilombino.com**, then **mempool.maveth.ca**, then **mempool.guide**, then **mempool.lazarus-xbt.xyz**. A height too low to be XBT's is rejected. The supply the supply follows the original 21-million issuance schedule up to that block. XBT kept BTC's full ledger at the split, so the coins inherited from BTC are counted. If every explorer is down, the site estimates the height from the last good reading and labels the figure "Estimate".
- **Market cap** = price × total mined supply. The fully diluted value at 21M is shown alongside it.
- **1h / 24h / 7d changes and price history** come from the site's own price log. It records the blended price every minute, keeps every reading for 8 days, and keeps hourly summaries for about 400 days. Gaps (for example, while a copy wasn't running) are filled at startup and every 3 hours: the copy on your computer copies the live site's log from truecap.net, and both copies use xbt.live's price series for times before Nov 29, 2026 (after that, xbt.live's series still follows NeoxEX's distorted price). NeoxEX data is no longer used.
- **Chart candles:** 5m to 4H are built from that price log. 1D uses xbt.live's daily reference price, plus today's candle from the log. Only the 1D chart shows volume.
- **XBT wallets, places to spend & more:** a section on the XBT page listing wallets, places that accept XBT, exchanges and swaps, block explorers and guides, with safety tips first. The lists come from xbt.live and live in `config.json` under `xbtResources`.
- **Logo:** downloaded once from Neoxa, then kept on disk.

### Live prices
- **Prices update live, with no page refresh,** for every coin that Kraken or Coinbase trades against the US dollar, or Gate.io against USDT, plus XBT. Once the Frankfurt helper is connected, Binance's and Bybit's USDT prices are added (see "The Frankfurt helper"). **Blended:** when several exchanges have a price from the last 2 minutes, the price shown is their average weighted by trading volume, leaving out any exchange more than 1% from the rest, so one exchange's odd trade can't move it. The LIVE badge's hover lists the exchanges in the blend. (`live.blend`, `live.blendSeconds`, `live.outlierPct`.) That's about 80% of the coins that aren't stablecoins (164 of 204 when this was written), including nearly all of the actively traded ones. When a trade happens:
  - the price changes and flashes green or red;
  - the % changes and market cap update;
  - the newest chart candle moves.

  A coin's page shows a green **LIVE** badge while its price is streaming. Hover over the badge to see which exchange it comes from.
- **How coins are matched:** by ticker. Different coins can share a ticker, so an exchange's price is only used while it stays within 10% of CoinGecko's (`maxDiffPct`). Otherwise the coin keeps CoinGecko's price. When more than one exchange lists a coin, the one with the most 24h volume is used. Gate.io prices are in USDT and are converted with Tether's price; Gate.io pairs with under $25,000 of 24h volume are ignored, because Gate lists many small tokens that share tickers with bigger coins. Stablecoins are skipped, since their price barely moves.
- **Every tracked exchange counts (since Dec 31, 2026):** besides the five streamed exchanges, the price of every other exchange TrueCap tracks (OKX, Upbit, Bitget, MEXC, KuCoin, HTX and the rest, 28 in all) is blended in, from the full price lists the volume count reads every couple of minutes. Each exchange counts once (its streamed price if it has one), is weighted by its volume (at least $10,000 a day), and is left out if it's more than 2% from the volume-weighted middle price (list prices are up to a few minutes old). With three or more exchanges, none counts for more than 40% of the weight, so an exchange reporting inflated volume can't decide the price, and exchanges the exchange check flags for volume far out of line with their order books (over 5× the typical exchange) are left out entirely. Coins none of the streamed exchanges list now get a blended price from these lists instead of CoinGecko's. Settings: `live.useLists`, `listFreshSeconds`, `listOutlierPct`, `listMinVolumeUsd`, `maxSharePct`, `suspectTurnover`, `listExclude`. The private health report shows how many coins have list prices and which exchanges were left out (`listPrices`).
- **XBT** streams from NonKYC's XBT/USDT and XBT/BTC trades, blended with the other XBT markets the same way as the full price.
- **Every other coin** (tokenized funds, exchange tokens like LEO and GT, and coins that trade mostly elsewhere) updates every minute, when the server refreshes from CoinGecko. Open pages and charts pick that up without a refresh too.
- **Data use:**
  - Pages get new prices at most once a second, and only for the coins on screen.
  - A page that's hidden in a background tab stops receiving prices until it's viewed again.
  - Visitors' browsers only connect to TrueCap, never to the exchanges, so more visitors don't mean more exchange or CoinGecko requests.
- **If a stream drops,** the server reconnects by itself. If Kraken's stream keeps failing, or the computer's Node.js is older than version 22, Kraken prices are checked every 5 seconds instead. Coinbase-only coins then update every minute.
- **CoinGecko usage:** refreshing every minute uses about 43,000 credits a month for the coin list, plus coin pages people open (each is kept for 10 minutes). That fits in the Basic plan's 100,000. To use fewer, set `refreshSeconds` back to 120.

### TrueCap's own numbers
TrueCap is gradually moving off CoinGecko (see "The plan" below). Right now:
- **From TrueCap itself:**
  - **Prices:** the live exchange prices above.
  - **1h, 24h and 7d % changes, the 7-day sparklines, and the 24h high and low:** from TrueCap's own price history.
  - **Ranks:** sorted by market cap at TrueCap's own prices.
  - **Charts:** every candle size (see "Advanced charts").
  - **All-time high and low, and the 30-day and 1-year change on coin pages:** from TrueCap's price history, using hourly and daily closing prices rather than candle wicks, so a momentary spike on one exchange can't become an all-time high. CoinGecko's figure is used only where TrueCap's history doesn't reach back far enough, such as an all-time low from before the coin's exchange listing. Coin pages say which applies.
  - **Total market cap:** every coin on TrueCap added up (XBT included) at TrueCap's prices, counting everything, the way CoinGecko does. Dominance and the 24h change are calculated from that total.
  - **Logos:** downloaded once and served from truecap.net (`/logo/<coin id>`), refreshed weekly, so pages don't depend on CoinGecko's image servers.
  - **XBT's quote prices:** the SPM, XMR, USDT and USDC prices used to convert XBT's pairs come from TrueCap's own live prices. CoinGecko is only asked about a currency TrueCap doesn't list, such as NEOX.
- **Total 24h volume:** TrueCap's own count across 47 exchanges plus DEXs (see "TrueCap's own volume" below).
- **Backups before CoinGecko** (see "Backups" below): where TrueCap has no figure of its own, a coin's price, volume and supply come from CoinPaprika where it agrees with CoinGecko.
- **Still from CoinGecko:**
  - which coins are in the top 250, and their names;
  - figures for the ~55 top-250 coins CoinPaprika doesn't list (mostly tokenized funds, stocks and private-credit tokens), and for coins where CoinPaprika's figure is far from CoinGecko's;
  - the safety check below.
- **Safety check:** while the paid CoinGecko plan updates every minute, TrueCap compares each of its own % changes with CoinGecko's.
  - If one is far off (more than 3 percentage points and more than half the size), CoinGecko's figure is shown instead.
  - Each such case is listed in a private report at **/api/selfcheck**, which uses the same password as the stats page. The report also shows how many coins use TrueCap's own numbers, the typical difference from CoinGecko's, the chart history fill, and disk use.
- **The plan:**
  1. Own prices, changes, ranks, charts, all-time highs, totals and logos. **Done.**
  2. Own volume, counting each trade once across 47 exchanges plus decentralized exchanges, with a helper server in Frankfurt for the exchanges that block US servers; steadier blended prices; deeper Binance charts. **Done.**
  3. Own supply for the coins free public sources cover, with CoinGecko as the backup. **Done** (see "TrueCap's own supply figures").
  4. Coin pages: TrueCap's own descriptions, links and categories, its own markets table, and its own all-time highs and lows. **Done** (see "Coin pages").
  5. Keep CoinGecko only for spotting which coins belong in the top 250, checked once a day, and move to CoinGecko's free plan before the paid year ends.

### TrueCap's own volume
- **What's counted:** every pair on 47 exchanges, read from each exchange's full price list every 2 minutes, plus DefiLlama's total for decentralized exchanges (DEXs, every 15 minutes) and XBT's own markets.
  - **The first 14:** Binance, Bybit, OKX, Coinbase, Bitget, Upbit, MEXC, Gate, HTX, KuCoin, Kraken, Crypto.com, Bitfinex, Bitstamp.
  - **Added next (the biggest in CoinGecko's top 100 that were missing):** Pionex, Bitazza, Bullish, WEEX, Biconomy, Hotcoin, Toobit, LBank, DigiFinex, Ourbit, WhiteBIT, XT.COM, Bithumb, CoinW. Niza.io was also on the list but has no public price list.
  - **Check:** for the first 14, TrueCap's count matched CoinGecko's own figures for the same exchanges ($15.5B vs $15.7B).
- **Each trade once:** the total counts a BTC/USDT trade once. A coin's own volume counts every pair it's on, on either side, the usual way (so USDT's volume is large).
- **Dollar values:** stablecoins and coins at TrueCap's prices. Other quote currencies (EUR, KRW, TRY…) are worked out from the exchanges' own pairs. A pair whose price is more than 25% off the coin's TrueCap price is left out; it's usually a different coin with the same ticker.
- **Only real coins:** a pair is counted only if its coin is on TrueCap or in CoinPaprika's top 2,000 (price-checked the same way, and not counting the tokenized stocks CoinPaprika also lists). That leaves out exchanges' own tokenized stocks (Bitget alone reports well over $100B a day on those, which CoinGecko doesn't count) and tiny tokens. The self-check report shows how much was left out on each exchange (`leftOut`). Set `volume.onlyKnownCoins` to `false` to count everything.
- **What's shown:** set by `volume.mode` in config.json:
  - `"check"`: counted and compared in the self-check report; the site shows CoinGecko's.
  - `"total"`: the site's total volume is TrueCap's own, labelled "47 exchanges + DEXs" (the number that answered), with a per-exchange breakdown on hover.
  - `"all"` (now, since Dec 30, 2026): each coin's volume too: its volume on the 47 exchanges plus its decentralized-exchange pools (see "Decentralized exchanges" below). TrueCap's count is only shown when it's between `coinMinShare` (0.25) and `coinMaxShare` (3) times CoinPaprika's figure for that coin (CoinGecko's if CoinPaprika doesn't list it). Below that, the coin trades mostly on exchanges or blockchains TrueCap doesn't read; above it, a different token with the same ticker and price has usually been mixed in. Either way CoinPaprika's figure is shown, then CoinGecko's. When this was switched on, TrueCap's count was typically about 0.65x CoinGecko's, and about 70 of the top 250 fell outside the range. The self-check report shows how many coins use each source (`eachCoinShown`) and the ones that were too high (`tooHigh`).
  - If fewer than `minExchanges` (20) exchanges answer, the site shows CoinGecko's figure until they're back.
- **Expect a smaller number than CoinGecko's:** CoinGecko adds up hundreds of exchanges, so TrueCap's total will be lower. The self-check report shows the ratio.

### The Frankfurt helper (`relay.js`)
Binance, Bybit, KuCoin and Ourbit refuse servers in the US, where truecap.net runs. A second, small Render service in Frankfurt (`truecap-relay`, Starter plan) reads them and passes the data on:
- their full price lists, for the volume count;
- live Binance prices (every 2 seconds) and Bybit prices (every 10 seconds), added to the live price streams.
Any other exchange that starts refusing US servers is read through the helper automatically. The helper has no web pages, and answers only requests carrying the shared password (`RELAY_KEY`). Without it, everything else keeps working; Binance and Bybit are just left out.

### CoinPaprika cross-check
CoinPaprika's free list of the top 2,000 coins (every 10 minutes) and its market totals (every 30 minutes), no key needed, about 5,800 of the free plan's 20,000 requests a month. It's a second opinion in the self-check report (coins whose price differs by more than 5%, the typical price difference, and how TrueCap's total market cap and volume compare), and the source of the listed tier below.

### Listing rules and the Tokenized assets tab
- **Tokenized assets tab:** tokenized funds, stocks and loans (tokenized Treasury funds, private-credit notes, xStocks and other tokenized shares) are shown in their own tab, not ranked with cryptocurrencies and not counted in the total market cap. They're found from `coin-info.json`'s categories (checked by hand) or, for coins beyond the top 250, their name; `listing.tokenized.include` and `exclude` adjust it. Tokenized gold and silver that trade openly stay in the main list.
- **Trading rules (chosen and switched on Dec 30, 2026):** at least $100,000 a day (7-day average of TrueCap's own count, exchanges plus real DEX pools) on at least 2 venues (an exchange with $10,000+ a day, or a real DEX pool), and no more than 90% of trading on one venue (counted once the exchange check has been reviewed). No age rule. Safeguard: a coin only fails on volume if the referees' volume (the middle of CoinGecko's, CoinPaprika's and CoinMarketCap's; CoinPaprika's beyond the top 250) is below the minimum too. A coin newly failing is removed after 7 days in a row (coins failing in the first 2 hours after the rules were switched on were removed straight away), and comes back as soon as it passes. Removed coins aren't ranked or counted in totals, but their pages stay and say why. The stats page's "Listing rules" box lists removed coins, coins in the grace period, and coins mostly on one venue (also at **/api/listing-preview**; the state is kept in `listing-state.json`). Settings: `listing.rules` (`enforce: false` turns removal off).
- The **How TrueCap works** page (`public/how-it-works.html`, at /how-it-works) explains all of this to visitors.

### The listed tier (coins beyond the top 250)
Beyond the top 250, TrueCap lists the rest of CoinPaprika's top 2,000 in the same list, ranked by market cap (100 per page; search covers them all).
- **Which coins:** CoinPaprika's list, minus the coins TrueCap already lists in full (same ticker at the same price, or a market cap within 3x, or the same name), and minus wrapped, staked and bridged versions of other coins (stETH, WBTC, WETH, sUSDS…), which CoinGecko also leaves out of its rankings so the same money isn't counted twice, and minus coins worth less than $1M (`listed.minMarketCapUsd`; the bottom of CoinPaprika's list goes down to a few thousand dollars). That leaves about 1,080, so about 1,330 coins in all.
- **Price:** TrueCap's own, a volume-weighted average of the coin's pairs on the exchanges TrueCap reads for volume (every 2 minutes), when they trade it for at least $5,000 a day. Otherwise CoinPaprika's (every 10 minutes).
- **Market cap, supply, volume:** CoinPaprika's (market cap = price × supply). Each coin page says where its numbers come from.
- **1h / 24h / 7d change and sparklines:** from a small price record TrueCap keeps for these coins (every 5 minutes for 3 hours, hourly for 8 days, in `listed-prices.json`). Until it covers a period, CoinPaprika's change is shown; sparklines appear once 6 hours are recorded.
- **Coin pages:** description, links and categories from CoinPaprika, the coin's markets on TrueCap's exchanges (up to 60, the 15 biggest shown first with a "Show all" button), and the all-time high and 30-day / 1-year change from CoinPaprika. Fetched once and kept on disk (`listed/`), refreshed every 14 days.
- **Charts:** the coin's candles from Coinbase, Gate.io or Kraken when one of them trades it (all 8 sizes, fetched when viewed). Otherwise CoinPaprika's daily prices for the last year (1D, 1W) and TrueCap's own record (1H, 4H).
- **Moving up:** when a coin enters CoinGecko's top 250 it moves to the full tier automatically (live price, stored history), and old links and watchlist entries follow it.
- **Totals:** the total market cap counts every listed coin. Top movers stay among the top 250.
- **CoinPaprika requests:** the list every 10 minutes and the totals every 30 use about 5,800 of the free plan's 20,000 a month. Coin pages use at most `listed.callsPerDay` (350) more a day, so the limit can't be reached.

### TrueCap's own supply figures
For the coins free public sources cover (no sign-ups), the circulating supply, and so the market cap, is TrueCap's own:
- **From the block number and the coin's issuance schedule (exact):** Bitcoin/SPM (mempool.space), Dogecoin.
- **What the blockchain reports:** Ethereum, Bitcoin Cash, Litecoin and Monero (Blockchair), Cardano (Koios: circulation plus unclaimed staking rewards), Stellar (the Stellar Development Foundation's dashboard), NEAR (total supply, all circulating), Hedera (mirror node, released supply), Hyperliquid (its own API).
- **US-dollar stablecoins** (USDT, USDC, RLUSD, PYUSD, USD1…): DefiLlama's count of tokens in circulation on every chain.
- **When the figures differ a lot:** a coin whose figure is more than 10% away from CoinGecko's keeps CoinGecko's, because the sources usually count "circulating" differently (e.g. tokens parked in a savings version). The self-check report lists every coin with both figures, flags any more than 2% apart, and shows source errors. Settings: `supply.mode`, `supply.maxDiffPct`, `supply.useCoinGecko`, `supply.skip`.
- **Not covered:** XRP, BNB, Solana, TRON and Zcash (their sources need a sign-up, or a call on which wallets count), and tokens like LINK, UNI, AAVE and SHIB, whose "circulating" amount is a judgment about team and treasury wallets. These use CoinPaprika's figure where it agrees with CoinGecko's (see "Backups").
- Each coin page says when its supply is TrueCap's, and shows CoinGecko's for comparison.

### Decentralized exchanges (DEXs)
Each coin's volume includes its trading on DEXs such as Uniswap, PancakeSwap, Orca and Raydium, from [DexPaprika](https://dexpaprika.com)'s pool lists (`dex` in config.json, `lib/dex.js`). DexPaprika is free; commercial use needs a visible link to it, which the coin pages and footer show.
- **Which blockchains:** Ethereum, Solana, BNB Chain, Base, Arbitrum, Polygon, Avalanche, Optimism, TRON, Sui, HyperEVM, Sonic, Aptos, TON, Mantle, Unichain, Linea and zkSync (`dex.networks`).
- **Only real pools:** a pool counts only if it holds at least $100,000 (`minLiquidityUsd`) and had at least 500 trades in the last day (`minTxns24h`). A pool whose 24h volume is more than 50 times the money in it (`maxVolumeToLiquidity`) is left out as likely fake: DEX lists are full of pools showing hundreds of millions of dollars from a handful of trades.
- **Matched by contract address, never by ticker:** anyone can make a token called "PEPE", so pools are matched to coins only by their tokens' addresses, from `token-addresses.json` (built Dec 30, 2026 from CoinPaprika's contract lists and the token links in `coin-info.json`), CoinPaprika's contract lists for coins the file doesn't cover (looked up a few at a time), and the wrapped versions of chain coins (WETH counts as ETH, WSOL as SOL, WBNB as BNB, and so on).
- **Counted like a centralized exchange pair:** an ETH/USDC pool's volume counts for both ETH and USDC.
- **How often:** every 30 minutes with a free DexPaprika key (`DEXPAPRIKA_KEY` on Render), otherwise every 2 hours to stay inside DexPaprika's no-key allowance. It's a 24-hour total, so it changes slowly.
- **On coin pages:** the busiest pools appear in the markets table, marked "DEX".
- **Exchanges with inflated volume are left out** (since Dec 31, 2026): any exchange the exchange check finds reporting more than 5 times the typical exchange's trading per dollar of orders, on at least 3 of the coins it checks, is left out of TrueCap's volume count and so of its prices, automatically, for as long as that's true (`volume.excludeSuspect`, `volume.suspectTurnover`). Exchanges can also be left out by hand (`volume.exclude`, by key). Exchanges can be left out of prices only with `live.listExclude` (by name; empty since Jan 1, 2027, when Pionex and WEEX were put back after the exchange check found their volume normal). The self-check report lists left-out exchanges with the reason (`leftOutOfCount`).
- **Exchanges built into blockchains** (since Dec 31, 2026; `dex.native`, `lib/native-dex.js`), which DexPaprika doesn't cover, are added every 15 minutes from each chain's own data:
  - **THORChain:** RUNE's swap volume over the last 24 hours, from THORChain's Midgard data service. Each pool trade counts, so a BTC → ETH swap (BTC → RUNE, then RUNE → ETH) counts as two RUNE trades, the same way two trades on any exchange would. This lines RUNE's volume up with what CoinGecko shows.
  - **Hyperliquid spot:** each token's 24h traded value on Hyperliquid's built-in spot exchange, from Hyperliquid's own API, for tokens matched by their HyperCore token number (`dex.native.hyperliquid.tokens`, HYPE is 150), never by ticker, and only while the price there is within 10% of the coin's. Bridged copies such as UBTC or UETH aren't counted for the original coin.
  - **Osmosis:** each Cosmos-native coin's 24h volume on Osmosis (ATOM, TIA, OSMO and the others in `dex.native.osmosis.coins`), from Numia's public Osmosis data, matched by the CoinGecko id in Osmosis's token registry and checked against the coin's price. Bridged BTC, ETH and stablecoins aren't counted.
  - If one of them can't be read, its last figure is kept for up to 3 hours. They appear in the coin page's markets table.
- **The site's total volume** still uses DefiLlama's figure for all DEXs, which covers every DEX, including small ones.
- **Self-check report:** `volume.dex` shows pools used, pools left out as fake, unmatched pools and each blockchain's total.

### Three referees, and the blockchain as a check
CoinGecko, CoinPaprika and CoinMarketCap (free Basic plan, `COINMARKETCAP_API_KEY`) act as referees, not as the answer:
- **Circulating supply:** TrueCap's own figure where it has one (unless it's more than `supply.maxDiffPct` from the referees). Otherwise the figure at least two of the three referees agree on within 2% (`backups.agreePct`). If none agree, the middle figure is used and the coin page says the referees disagree and shows all three; the self-check report lists these (`supply.referees.disputed`).
- **Total supply from the blockchain:** for tokens on a single chain, TrueCap reads `totalSupply()` from the token's contract through each chain's own public connection (Ethereum, BNB Chain, Base, Arbitrum, Polygon, Avalanche, Optimism) and, with `HELIUS_API_KEY`, Solana's. It's used for the total supply and fully diluted value when it's consistent with the referees (at least their circulating figure). A total well below it usually means the listed contract is a bridged copy of a coin that lives on its own chain, so it isn't used and the self-check report lists it (`supply.referees.blockchainTotalBelowCirculating`). It never lowers a coin's circulating supply. Tokens on several chains are skipped, because adding bridged copies double-counts. Solana's own circulating supply also comes from the network itself (through Helius).
- **Volume reference:** the middle of the three referees' figures.
- **Price backup:** TrueCap's exchange lists, then CoinPaprika, then CoinMarketCap, then CoinGecko.
- **Why not Etherscan:** its free plan is for personal and research use, and no longer covers BNB Chain, Base, Optimism or Avalanche, so TrueCap asks the blockchains directly instead.

### Backups (where TrueCap has no figure of its own)
For the top 250, in this order (`backups` in config.json):
- **Price**, for coins no live stream covers: TrueCap's volume-weighted average across the price lists of the 47 exchanges it reads (every 2 minutes, at least $5,000 of trading a day, and within 5% of CoinGecko's price); then CoinPaprika's (every 10 minutes, within 10%); then CoinGecko's. The closeness checks keep out a different token with the same ticker. % changes and charts then come from TrueCap's own price history, as for the other coins.
- **Circulating supply**, for coins without TrueCap's own figure: CoinPaprika's (its market cap ÷ its price) when it's within 10% of CoinGecko's. That's about 140 of the top 250; for most the two are within a fraction of a percent. Where they're further apart (about 30 coins, e.g. Zcash, IOTA, LayerZero), one of them counts "circulating" differently or is wrong, so CoinGecko's stays and the self-check report lists the coin with both figures (`supply.coinPaprika.disagreeWithCoinGecko`).
- **Volume:** see `"all"` under "TrueCap's own volume".
- **Each coin page** says where its price, volume and supply come from.
- **Right after a restart**, the first minute or two use CoinGecko's figures until CoinPaprika's list has loaded and been matched.
- **Limit:** about 55 of the top 250 aren't in CoinPaprika's top 2,000 at all (mostly tokenized funds, tokenized stocks and private-credit tokens). For those, CoinGecko is still the only backup.

### Coin pages
The top 250 coins' pages no longer load anything from CoinGecko when opened (`coinPages.source`):
- **About:** short descriptions and links written for TrueCap in `coin-info.json` (248 coins, checked Dec 30, 2026), keeping only facts and links the sources agree on. The top ~100 were checked against both CoinGecko and CoinPaprika; for the rest, CoinPaprika's text couldn't be fetched at the time (it limits requests), so they were written from CoinGecko's material and known facts, leaving out anything unconfirmed. Usually 2–3 sentences, longer where a project needs more explaining. A coin not in the file (e.g. one that just entered the top 250) shows CoinPaprika's description, or CoinGecko's while TrueCap still uses it (`coinPages.coinGeckoFallback`). The page says where its text comes from. Since Dec 31, 2026 the file also has TrueCap's own text for about 450 coins beyond the top 250 (keyed by their CoinPaprika id, e.g. `egld-elrond`), written from the projects' public information and CoinPaprika's listing (CoinPaprika's own descriptions were often vague or wrong); these entries carry a `from` field that the page shows, and use CoinPaprika's website and explorer links unless the entry has its own. Listed coins without an entry still show CoinPaprika's description.
- **Markets:** every pair the coin trades in on the 47 exchanges TrueCap reads (updated every 2 minutes, up to 200). The 15 biggest are shown first, and a "Show all markets" button opens the rest.
- **All-time high / low, 30-day / 1-year change:** TrueCap's price history. Where it doesn't reach back far enough, the all-time high and changes come from CoinPaprika, and the low card reads "Lowest since [date]" instead of claiming an all-time low.
- **Charts for coins no exchange trades** (mostly tokenized funds): TrueCap's recorded prices, with CoinPaprika's daily prices before that (`coinPages.chartFallback`).
- **To edit a description:** change the coin's entry in `coin-info.json` (keys: `about`, `website`, `explorers`, `links`, `categories`, `launched`, `checked`, and optionally `from`) and upload it; no restart needed.
- **Your own text wins:** a coin in `descriptionOverrides` (in `config.json`) shows that text instead, marked "Written by TrueCap". This is where Spamcoin's (SPM) description lives. The XBT page has its own text and isn't affected by any of this.

### Page addresses
Every page has its own address: `truecap.net/` (the list), `truecap.net/coin/<id>` (e.g. `/coin/solana`, or `/coin/shfl-shuffle` for a listed-tier coin) and `truecap.net/xbt`.
- **For search engines and link previews:** each address comes with its own title, description and a short summary (price, market cap, volume, rank, supply) already in the page, and **/sitemap.xml** lists every page. `robots.txt` points to it.
- **Old links keep working:** `#coin-<id>` and `#xbt` links move to the new address. A coin that moves from the listed tier to the full tier gets a permanent redirect from its old address.
- **Tip:** once this is live, add the site to Google Search Console (search.google.com/search-console) and submit `https://truecap.net/sitemap.xml`, so Google finds the coin pages sooner.

### The exchange check (a report; nothing on the site changes)
Heavy real trading needs real orders behind it, so an exchange that reports far more trading than its order books could support is probably inflating its volume. Every 30 minutes TrueCap reads the order books of BTC, ETH, SOL, XRP and DOGE on each of the 47 exchanges (Binance, Bybit and Ourbit through the Frankfurt helper) and compares:
- **depth:** dollars of buy and sell orders within 2% of the price;
- **reported:** the exchange's own 24h volume for that pair;
- **turnover:** reported ÷ depth, and how that compares with the typical exchange on the same coins (`turnoverVsTypical`: 1 = typical, 5 = five times more trading per dollar of orders).
It keeps 48 hours of readings and compares medians, so one odd moment doesn't count. Private report: **/api/exchange-check** (stats password). Settings: `exchangeCheck` in config.json.

### Daily volume record (for the listing rules)
Every hour TrueCap records each coin's 24h volume on every exchange it reads and on DEX pools, and keeps the day's average in `volume-days/` on the disk (120 days). This is what rules like "at least $X a day averaged over 7 days, on at least 2 exchanges" will use. Private: **/api/eligibility** shows each coin's figures.

### Data-source alerts (on the stats page)
The private stats page (/stats) starts with a **data sources** panel: every source TrueCap depends on (the CoinGecko and CoinPaprika lists, the live price streams, the Frankfurt helper, each of the 47 exchanges' price lists, DefiLlama, DexPaprika, each supply source, and XBT's explorers and markets), with its state.
- **Green:** all working. Click "All __ data sources" to see each one and its latest reading.
- **Red box:** a source has been broken for at least 10 minutes (shorter hiccups usually fix themselves and aren't flagged). It names the source, how long it's been broken, the error, and what it affects on the site.
- The server checks every 2 minutes whether or not the page is open. The same information is at **/api/health** (same password as the stats page).

### Top movers
At the top of the home page: the 5 biggest gainers and 5 biggest losers over 24h or 7d, among listed coins with at least $250K of 24h trading volume. It updates live: as prices stream in, the panel re-sorts itself (at most every 2 seconds), so coins can move in and out of the top 5 without a refresh.

### Going back to CoinGecko's coin pages
Setting `coinPages.source` to `"coingecko"` brings back the old coin pages: fetched from CoinGecko when someone opens the page (kept for about 10 minutes), with CoinGecko's top 25 markets and trust ratings, its description (or your own, from `descriptionOverrides`) and links. The all-time high and low, the 30-day and 1-year changes and the 24h range still come from TrueCap's own prices where they reach back far enough. Setting `coinPages.chartFallback` to `"coingecko"` does the same for charts of coins no exchange trades.

### Advanced charts (every coin)
- **Candle sizes on every chart:** 1m, 5m, 15m, 30m, 1H, 4H, 1D and 1W, as candles or a line. The size a visitor picks is remembered for every chart.
- **Which exchange:** Binance for every coin it trades with at least $100K a day (read through the Frankfurt helper, history since 2017 or the coin's listing on Binance), otherwise the busiest of Gate.io / Coinbase, or Kraken. When a coin moves to Binance, the candles TrueCap stored from another exchange before Binance's history starts are kept, so charts only get longer. (`charts.binance`, `charts.binanceMinVolumeUsd`.)

| Candles | How far back | Where they come from |
|---|---|---|
| 1m | about 1 day | the coin's exchange, when the chart is opened |
| 5m | about 5 days | the coin's exchange, when the chart is opened |
| 15m | about 2 weeks | the coin's exchange, when the chart is opened |
| 30m | about 1 month | the coin's exchange, when the chart is opened |
| 1H | about 14 months (more is stored as it builds up) | stored by TrueCap |
| 4H | about 4½ years | stored by TrueCap |
| 1D | full history (Bitcoin back to 2013 on Gate.io) | stored by TrueCap |
| 1W | full history | built from the daily candles |

- **One exchange per chart:** each coin's chart uses the candles of one exchange, the busiest of Gate.io and Coinbase for that coin (or Kraken if it's the only one). It stays on that exchange so the chart is consistent.
  - A line under the chart names the exchange and pair, and the volume bars show that exchange's volume, in the coin.
  - The newest candle moves live with the price shown at the top of the page.
- **Stored history:**
  - When a coin is first seen, TrueCap fills its chart history from the exchange, as far back as the exchange goes. This happens in the background after starting; a chart opened before then fills that coin first, in a few seconds.
  - Every 15 minutes it adds the latest hourly candles, with volume.
  - All candles are kept forever: about 45 MB a year for 250 coins, so the 1 GB disk lasts many years. To save space later, set `keepHourlyYears` to a number of years. Hourly candles older than that are then condensed into 4-hour and daily candles, which is permanent.
  - It's stored in compact files on the data disk under `coin-history`: about 175 KB per coin per year of hourly candles, roughly 130 MB to start and about 45 MB more each year.
- **Coins no tracked exchange lists** (mostly tokenized funds, gold and stablecoins) have 1H, 4H, 1D and 1W charts only; the minute sizes are greyed out. Their charts use the prices TrueCap records, with CoinGecko's price history filling in before that. That history isn't stored and has closing prices only, so it draws as a flat line.
- **XBT's chart** is built from TrueCap's blended price across the XBT markets.
  - Its 1-minute candles are recorded from that live price.
  - The 5m–30m candles reach about 8 days back.
  - The daily and weekly candles use xbt.live's daily reference price, with volume across XBT markets.
- **Indicators:** any number of EMAs and SMAs (each with its own length and color), Bollinger Bands (adjustable length and width), volume, RSI, and MACD.
- **Drawing tools:** ray, trend line and horizontal line. The 🧲 **Snap** option locks points to the nearest candle's open, high, low or close, or to the ends of other drawings. Drawings can be selected, dragged, and deleted.
- **Moving around:** scroll to zoom (pinch on phones), drag to pan, double-click or double-tap to reset.
- **Full screen:** the button at the end of the chart toolbar.
  - On computers, Android phones and iPads it uses the browser's full screen. On iPhones, which only allow full screen for videos, the chart fills the browser window instead.
  - Press the button again or Esc to go back.
  - The candle size, zoom, indicators and drawings carry over, and the live candle keeps moving. Turning a phone sideways gives the widest view.
- Indicator settings are saved in the visitor's browser. Drawings are saved per coin.

### Phones and dark mode
- On phones, the list shows the rank, star, name, price with its 24h change, and a shortened market cap. Every page fits normal phone screens, and the charts support touch.
- **Dark mode:** the ☾ / ☀ button in the header switches between light and dark. Until a visitor chooses, the site follows their device setting. The choice is remembered.

---

## Running it on your own computer (Windows)

Double-click one of these files in the project folder:

| File | What it does |
|---|---|
| `1 - Preview with demo data.bat` | Runs the site with made-up sample data (purple **DEMO DATA** banner). Doesn't need internet. |
| `2 - Start TrueCap (live prices).bat` | Runs the site with live prices and opens it at http://localhost:8080 |
| `3 - Test the price sources.bat` | Checks each data source once and shows which ones worked |

Keep the black window open while you use the site; closing it stops the site. If the window says **"TrueCap is already running"**, an older copy is still open. Close it, or end **Node.js JavaScript Runtime** in Task Manager.

The `.bat` files need Node.js. If it's missing, they open the download page; install the **LTS** version with all the default options.

On Mac or Linux, use `npm run demo`, `npm start` or `npm run check` instead.

---

## Updating the live site

The live site runs on **Render** and is stored on **GitHub** (repository `TrueCap`). To publish changes:

1. Test them on your computer first.
2. On GitHub, upload each changed file into **the same folder it's in on your computer**. Use **Add file → Upload files**, then **Commit changes**. For example, `public/index.html` goes into the `public` folder on GitHub.
3. Render notices the change and updates truecap.net automatically. While it restarts, the site may show **"Bad Gateway"** for 1–3 minutes; that's normal.
4. If an update fails, open the **truecap** service in Render, look under **Events**, and check its **Logs**.

Hosting setup, Render settings, and how the domain is connected are described in **HOW-TO-PUT-ONLINE.md**.

### Traffic stats (private)
Open **https://truecap.net/stats** to see visitors today and active now, daily visitors, page views, top pages, which websites send visitors, and phone vs computer. Choose 7 days, 30 days, 90 days or 1 year.
- **Turning it on:** in Render, open the truecap service, go to **Environment**, and add `STATS_PASSWORD` with a password of your choice. Opening /stats shows a sign-in form; after signing in you stay signed in for 30 days in that browser ("Sign out" at the top ends it, and changing the password signs everyone out). After 10 wrong passwords from one address, sign-in pauses for 15 minutes. On your own computer, /stats works without a password.
- **Privacy:** no cookies. Each visitor is counted once a day using a one-way code made from a secret that changes daily, so visitors can't be followed across days, and IP addresses aren't stored. Bots and crawlers are skipped.
- **Your own visits** aren't counted on any browser where you've opened /stats. A checkbox there turns this on or off.
- The totals are kept in `stats.json` on the Render disk for about 400 days.

### Frankfurt helper setup (one time)
1. **Make a password:** a long random one (at least 16 characters, letters and numbers), e.g. from a password manager. This is `RELAY_KEY`.
2. **Create the helper:** in Render, click **New → Web Service**, pick the TrueCap repository, and set:
   - **Name:** `truecap-relay`
   - **Region:** **Frankfurt (EU Central)**
   - **Build command:** `echo "No build step needed"`
   - **Start command:** `node relay.js`
   - **Instance type:** Starter
   - **Environment:** add `RELAY_KEY` (the password) and `NODE_VERSION` = `22`
   - **Health check path** (under Advanced): `/healthz`
3. **Copy its address** from the top of its page, e.g. `https://truecap-relay.onrender.com`.
4. **Connect the main site:** open the **truecap** service → **Environment**, add `RELAY_URL` (the address) and `RELAY_KEY` (the same password), and save. The site restarts.
5. **Check:** open https://truecap.net/api/selfcheck: `frankfurtHelper.livePrices.state` should say `connected`, and under `volume`, Binance and Bybit should show `"via": "Frankfurt helper"`.

### CoinGecko key
Set on Render as the environment variable `COINGECKO_API_KEY`. The site works out on its own whether the key is a free **Demo** key or a **paid** key, and uses the matching CoinGecko address. The startup log says which. Normal use takes about 30,000 requests a month, plus whatever visitors use opening coin pages. Your usage is shown in CoinGecko's Developer Dashboard.

---

## Settings (`config.json`)

| Setting | What it controls |
|---|---|
| `siteName` | The name in the logo, browser tab title and footer. A trailing "Cap" is highlighted in gold. |
| `nameOverrides` | Display names for CoinGecko coins, by CoinGecko id, e.g. `"bitcoin": "Spamcoin"` |
| `symbolOverrides` | Display tickers, e.g. `"bitcoin": "spm"`. Searching still finds the original ticker. |
| `descriptionOverrides` | Your own "About" text for a coin, in place of the one in `coin-info.json` (or CoinPaprika's / CoinGecko's). Spamcoin's text is here. |
| `xbtResources` | The wallets / spend / exchanges / explorers / learn lists on the XBT page, and the safety tips |
| `refreshSeconds` | How often every coin's data refreshes from CoinGecko (60 = once a minute) |
| `live` | Live prices: `enabled` (true / false), `maxDiffPct` (how far an exchange's price may be from CoinGecko's before it's ignored, default 10), `skipStablecoins`, `exclude` (CoinGecko ids never to stream), the Kraken, Coinbase, Gate.io, Binance and Bybit (with `minVolumeUsd`) and NonKYC feeds, `throttleMs` (most frequent update sent to pages, default 1000), and `pollSeconds` (how often to check Kraken when its stream isn't available, default 5) |
| `independence` | `ownNumbers`: use TrueCap's own prices, % changes, sparklines and 24h high/low where it has them (true / false). `checkAgainstCoinGecko`: show CoinGecko's figure when TrueCap's is far off, and list it at /api/selfcheck (turn off once CoinGecko only updates hourly) |
| `charts` | `windows`: how many candles each chart size loads (0 = all). `keepHourlyYears`: `"forever"` (the default) keeps hourly candles forever; a number of years condenses older ones into 4h and daily candles. `topUpMinutes`: how often the latest hourly candles are added (default 15). `cacheSeconds`: how long a minute chart is reused before asking the exchange again |
| `volume` | TrueCap's own volume: `mode` (`"check"`, `"total"` or `"all"`, see "TrueCap's own volume"), `everySeconds` (default 120), `minExchanges` (set to 20), `coinMinShare` and `coinMaxShare` (when each coin's own count is shown; 0.25 and 3), `maxDiffPct` (default 25), `onlyKnownCoins` (default true), `exchanges` (which to count), `defillama` and `dexEverySeconds` (DEX total), `helperLivePrices` (live Binance and Bybit prices through the helper) |
| `coinPages` | Coin pages: `source` ("truecap" or "coingecko"), `coinGeckoFallback`, `chartFallback` ("coinpaprika" or "coingecko") |
| `dex` | Decentralized-exchange volume: `everyMinutes` (with a key, default 30), `keylessEveryMinutes` (120), `minLiquidityUsd`, `minTxns24h`, `maxVolumeToLiquidity`, `networks` |
| `listing` | `tokenized.include` / `exclude` (the Tokenized assets tab), and `rules`: `minVolumeUsd`, `minVenues`, `venueMinUsd`, `maxShare`, `maxShareEnforce`, `graceDays` |
| `backups` | Where TrueCap has no figure of its own: `minListVolumeUsd` and `maxListPriceDiffPct` for prices from the exchanges' lists, `maxPriceDiffPct` and `maxSupplyDiffPct` for CoinPaprika's price and supply, `coinPaprika: false` to stop using CoinPaprika as a backup |
| `listed` | The listed tier: `enabled`, `maxRank` (2000), `minMarketCapUsd` (1000000), `minVolumeUsd` (5000, for TrueCap's own price), `callsPerDay` (350), `skipWrapped` (true) |
| `coinpaprika` | The CoinPaprika cross-check: `enabled`, `everySeconds` (default 600), `globalEverySeconds` (default 1800) |
| `ownLogos` | `true`: serve coin logos from TrueCap (downloaded once, refreshed weekly); `false`: load them from CoinGecko |
| `topCoins` | How many coins to list in full, with live prices and stored history (default 250, including XBT). The listed tier comes on top of these. |
| `xbt.name`, `xbt.symbol` | XBT's display name and ticker |
| `xbt.marketCapSupply` | `"total"` (all coins mined so far) or `"max"` (21M) for XBT's market cap |
| `xbt.markets` | The XBT exchanges and pairs used for the price. `"paused": true` keeps an exchange listed but out of the price. |
| `xbt.outlierPct` | How far from the volume-weighted middle price a market can be before it's excluded (default 25%) |
| `xbt.supply` | Where the block height comes from: your own node (`rpc`), the `explorers` list (tried in order), or the time-based estimate |
| `xbt.history.sources` | Where gaps in the price log are filled from. `until` limits a source to data before a time; `localOnly` skips it on the live site. |
| `xbt.candles.dailyUrl` | Where daily XBT candles come from (xbt.live) |
| `xbt.logoUrl` | Where the XBT logo is downloaded from |

**Environment variables** (set on Render): `COINGECKO_API_KEY`; `STATS_PASSWORD`, which turns on the /stats page; `RELAY_URL` and `RELAY_KEY`, which connect the Frankfurt helper; `COINMARKETCAP_API_KEY` (free Basic plan, the third referee); `HELIUS_API_KEY` (free, Solana supply); `DEXPAPRIKA_KEY`, a free DexPaprika key for decentralized-exchange volume every 30 minutes (without it, every 2 hours); `DATA_DIR`, the folder for price history (XBT's and every coin's), visitor stats and the logo (`/var/data`, a persistent disk); and `PORT`.

---

### "Where the big sites differ" page (/differences)
- A public page (linked in the top menu) listing the coins whose **circulating supply** on CoinGecko, CoinMarketCap or CoinPaprika differs most from TrueCap's own reading (only coins TrueCap reads itself; sorted by the market cap gap that causes), the coins those sites disagree on among themselves, and the coins where another site reports far more **24h volume** than TrueCap counts (with the overall ratio for all coins). It explains that differences aren't always errors. Data: `/api/differences` (refreshed every 5 minutes). Settings: `differences` in config.json.

### Search engines
- Each coin page is sent to search engines with its own title and description, including its decentralization score (or, for tokens, who controls it), TrueCap's own description and the score's parts as plain text, plus structured data (schema.org WebPage and breadcrumbs). The sitemap includes every coin, /differences and /how-it-works. To get pages into Google faster, add the site to Google Search Console and submit https://truecap.net/sitemap.xml.

### Data checks (alarms on the stats page)
Alongside the data sources, the stats page's health box now runs checks on the numbers themselves, so a problem like Dec 31's (NonKYC left out of XBT's price) turns the box red instead of going unnoticed. A check that fails for longer than the usual grace period counts as broken. Settings: `alarms` in config.json.
- **XBT's price uses its busiest markets:** fails when markets holding more than half of XBT's volume are left out of its price (`maxExcludedShare`).
- **XBT's price didn't jump:** fails on a move of more than 25% in an hour (`xbtJumpPct`).
- **The number of listed coins is steady:** fails when the count changes more than 10% in an hour (`coinCountPct`).
- **Automatic developer counts look right:** fails when a monthly count falls below half of the researched count (e.g. the code moved to another repository).
- **Built-in exchange volume:** THORChain, Hyperliquid spot and Osmosis each reading correctly.
- **Exchanges left out of volume and prices** (information): which ones and why.

### Badges, widget and ready-made posts
- **Badge:** `/badge/<coin id>.svg` is a small "TrueCap decentralization | 71/100" image (green 65+, amber 45–64, red below; tokens say "see who controls it"). Each coin page's decentralization section has "Add this badge to your site" with HTML and Markdown code to copy, and the live price widget's code.
- **Widget:** `/widget/<coin id>` (or `/widget/xbt`) is a small live price card for an iframe: price, 24h change, circulating supply and a link back. Add `?theme=dark` for a dark version.
- **Ready to post:** the private stats page suggests posts for X from the site's own numbers (daily XBT update, decentralization changes, the top 5, the biggest supply difference, the volume ratio), with Copy and "Open in X" buttons. Nothing is posted automatically. Data: `/api/posts` (private).

### Decentralization ranking page (/decentralization)
A public, sortable ranking of every scored coin (the table is written into the page for search engines, with ItemList structured data), plus "Biggest changes in the last 30 days" from the daily score history (`DATA_DIR/dec-history.json`, recorded every 6 hours, kept 800 days). Data: `/api/decentralization/movers?days=30` and `/api/decentralization/history?id=<coin>`.

### Corrections from visitors
- **What visitors see:** a "Suggest a correction" link at the bottom of every coin page (and XBT's), and one in each decentralization section. It opens a short form: what it's about, what's wrong and what it should say, an optional source link, and an optional email or X handle for a reply.
- **Where they go:** saved in `DATA_DIR/corrections.json` (newest first, up to 2,000) and listed in a "Corrections from visitors" box at the top of the private stats page, where each can be marked done or dismissed. **Nothing changes on the site by itself.** To act on one, check its source and ask Claude to make the fix.
- **Abuse limits:** 5 per visitor per hour and 300 a day in total, length limits, and a hidden field that only bots fill in. Visitors' IP addresses are used for the hourly limit in memory only and never saved. Settings: `corrections` in config.json (`enabled`, `perIpPerHour`, `perDay`, `keep`).

### Decentralization scores (coin pages, information only)
- **What it is:** a score out of 100 on each scored coin's page, with six parts and the reasons and sources for each, plus a sortable "Decentralization" column in the coin list (hidden on phones). It does not affect listing. Explained for visitors at /how-it-works#decentralization.
- **The six parts and weights:** block production 20% (independent block builders needed to control the chain; DATUM and P2Pool miners count separately; 64+ = 100), control 20%, development funding 15% (concentration 50 points, conflicts 30, published 20), developers 10% (active in 90 days, sliding scale to 150), fair launch 20% (share of the starting supply not given to insiders), cost to run a node 15% (100 home PC, 60 desktop, 30 server, 10 data center).
- **Where it lives:** `decentralization.json` (researched by hand, first scored Dec 30–31, 2026; 139 coins and aliases as of Dec 31, plus control labels for 12 tokens in `tokens`, and `ownChains`: coins with their own blockchain still being researched, shown as "Soon"). The server re-reads it when it changes, so editing and uploading it updates the site with no restart. Each coin entry has `total`, `scores`, `raw`, `notes` (one per part) and `sources`. If you change a part's score, change `total` to match: the weighted sum of the six parts, rounded.
- **Kept up to date by itself:** each coin can list `devRepos` (e.g. `github:bitcoin/bitcoin`, `gitlab:gitlab.com/tezos/tezos`) and `devName`. Once a month (`decRefresh.everyDays`) `lib/dec-refresh.js` counts the different people who changed those repositories' main branch in the last 90 days (bots left out, someone on several repositories counted once) and the site uses that count for the developers part, recomputing the total and the note ("counted automatically on …"). Results are kept in `DATA_DIR/dec-refresh.json`; a repository that can't be read keeps its last count. Without a `GITHUB_TOKEN` in Render it runs slowly (GitHub allows 60 requests an hour), so a full pass takes a few hours; with one, minutes. A read-only token with no permissions is enough. Each coin also has `checked`, the date its hand-researched parts were last reviewed, shown on its page.

### Automatic token contract check (`lib/token-check.js`)
- **What it does:** once a day (`tokenCheck.everyHours`), for every listed token that isn't scored, hand-labelled or marked as having its own blockchain (`decentralization.json`: `coins`, `tokens`, `ownChains`), reads the token's contract from its main chain and records whether an admin can mint, freeze, seize, pause or upgrade it, and whether `owner()` is the zero address (ownership given up).
- **How:** EVM chains (Ethereum, BNB Chain, Base, Arbitrum, Polygon, Avalanche, OP Mainnet): the contract code is searched for the standard function selectors, and the standard proxy storage slots (EIP-1967, its beacon, and the older ZeppelinOS slot USDC uses) show whether the code can be replaced; for a proxy, the implementation's code is searched too. Solana: the mint account's mint and freeze authorities, plus Token-2022 extensions (permanent delegate, pausable). Tested against real contracts on Dec 31, 2026: USDT (mint, freeze, seize, pause), USDC and USD1 (mint, freeze, pause, upgradeable), PYUSD and PAXG (also seize), PEPE (ownership given up).
- **Where the addresses come from:** CoinGecko's coin list with platforms (one request a day) and CoinPaprika's contract lists per chain. Since Dec 31, 2026, tokens on Tron are checked too, through TronGrid's Ethereum-style interface (Tron addresses are converted to their hex form). Since Jan 1, 2027, Sui and TON tokens are checked too: on Sui, who holds the coin's TreasuryCap (a wallet can mint at will; a contract mints by its own rules; frozen or none found means no one can) and whether a DenyCap exists (the issuer can block wallets), through Sui's public GraphQL service; on TON, the jetton master's `mintable` flag and admin address (none = given up) through toncenter, and Tether's governed jetton code is known to let its admin freeze wallets, take tokens and replace the code. Tokens on other chains (NEAR and so on) show "not checked yet".
- **Results:** `DATA_DIR/token-check.json`, served with `/api/decentralization` as `auto`. Each token page turns them into one plain sentence (e.g. "An admin can freeze wallets, create new tokens and replace the contract's code") with a link to the contract on the chain's explorer.

## Data feeds (JSON)

| Address | Returns |
|---|---|
| `/api/v1/supply/xbt` | XBT supply as a plain number. This is the address to give CoinMarketCap or CoinGecko in a listing request. |
| `/api/v1/coins/markets` | All listed coins, in CoinGecko's `/coins/markets` format, with XBT included |
| `/api/xbt` | XBT detail: supply source and block height, per-market prices, and source status |
| `/api/xbt/history?days=7` | XBT's recorded price history (up to 35 days) |
| `/api/live?ids=bitcoin,ethereum` | Live price stream (Server-Sent Events) for the listed CoinGecko ids, or every live coin without `ids` |
| `/api/candles/ethereum?interval=1h` | Chart candles for any coin (CoinGecko id, or `bitcoin-blake2b` for XBT): `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d` or `1w`. Candles are lists of [time, open, high, low, close, volume], plus the exchange they come from |
| `/api/xbt/candles?interval=1h` | XBT candles as a plain list (older format) |
| `/api/coin/{id}`, `/api/coin/{id}/ohlc?days=30` | Coin details and candles (from CoinGecko, cached) |
| `/healthz` | Status check used by Render |
| `/stats`, `/api/stats?days=30` | Private traffic stats (password) |
| `/logo/bitcoin` | A coin's logo, served from TrueCap |
| `/sitemap.xml` | Every page address, for search engines |
| `/api/decentralization` | TrueCap's decentralization scores, reasons and sources |
| `/api/listed` | Every listed-tier coin (price, market cap, volume, changes, supply) |
| `/api/sparks?ids=a,b` | 7-day sparklines for listed coins |
| `/api/selfcheck` | Private: how TrueCap's own % changes and volume compare with CoinGecko's and CoinPaprika's, the Frankfurt helper, and the state of each live price stream (same password) |

---

## Project files

```
server.js              the server: fetches data, ranks coins, serves the site and the data feeds above
config.json            settings (see above)
lib/supply.js          XBT supply: block height → coins issued
lib/markets.js         reads each exchange's price format and averages the prices
lib/live.js            live price streams from Kraken, Coinbase, Gate.io and NonKYC (XBT), plus Binance and Bybit via the helper
lib/tickers.js         reads the full price list of each of the 47 exchanges
lib/volume.js          TrueCap's own 24h volume
lib/relay-client.js    live Binance and Bybit prices from the Frankfurt helper
lib/paprika.js         CoinPaprika: the cross-check and the list behind the listed tier
lib/listed.js          the listed tier (coins beyond the top 250)
lib/own-supply.js      TrueCap's own supply figures
coin-info.json         TrueCap's own About text and links for coin pages
decentralization.json  decentralization scores, reasons and sources for coin pages
token-addresses.json   each coin's contract addresses on each blockchain (for DEX volume)
lib/token-check.js     automatic token contract check (mint, freeze, pause, upgrade, owner)
lib/dex.js             decentralized-exchange volume from DexPaprika's pool lists
lib/depth.js           the exchange check (order-book depth vs reported volume)
lib/volume-days.js     the daily record of each coin's volume on each exchange
lib/cmc.js             CoinMarketCap, the third referee
lib/chain-supply.js    total supply read from the blockchains
relay.js               the Frankfurt helper (a separate small service)
render.yaml            Render settings for both services
lib/history.js         TrueCap's own price history for every coin
lib/backfill.js        fills gaps in recent price history from exchange candles
lib/exchange-candles.js  reads candles from Gate.io, Coinbase and Kraken
lib/charts.js          chart candles for every coin, and filling the stored chart history
lib/mockfetch.js       demo data for the preview mode
lib/stats.js           private visit counting
lib/stats.html         the /stats page
public/index.html      the website (list, coin pages, watchlist, dark mode)
public/chart.js        the advanced chart: indicators and drawing tools
fixtures/              sample data for the preview mode
render.yaml            Render setup (always-on server and a 1 GB disk)
HOW-TO-PUT-ONLINE.md   hosting and domain guide
data/                  price history and logo on your computer (not uploaded to GitHub)
```

Prices are for information only and are not financial advice.


## Added Jan 2, 2027
- **Reserves check** (`lib/reserves.js`, `config.reserves`) replaces the whole-exchange order-book rule, which padded order books could fool (it was leaving out Binance). Reserves from DefiLlama every 6 hours; an exchange reporting more than 1× its reserves a day is left out (20× where DefiLlama tracks under $25M, since that figure is probably incomplete). Exchanges with no reserve data get a **traffic check** (`config.exchangeTraffic`, monthly visits from Similarweb by hand; over $1,000 a day per monthly visit is left out); with no traffic figure either they're counted and marked "reserves not published" (listed on the stats page).
- `lib/volume.js` now records each exchange's **reported** trading (known coins and stablecoins) even when it's left out.
- The single-market check's "typical" is worked out from exchanges that pass the reserves check (`depth.report(trusted)`). Prices leave out the same exchanges as the volume count.
- Exchanges page: Reserves and Trading ÷ reserves columns; fake volume report and How it works rewritten for the new checks; `/api/v1/exchanges` adds `reported_24h_usd`, `reserves_usd`, `trading_vs_reserves`, `reserves_limit`.

### Every-coin supply, no venue rule, new footer (Jan 2, 2027, night)
- **`supply.definition: "existing"`** (owner's choice): every coin in existence minus burned and code-locked coins. Native sources give `existing` (Hedera 50B, Tezos total…); sources still needing a review (`review`: Solana, Stellar, Hyperliquid stake/foundation details; Celestia, Avalanche, Aptos chain-enforced lockups) keep their circulating figure or an outside one meanwhile, labeled. **Tokens:** `lib/chain-supply.js` reads the home chain (Ethereum when bridged), subtracts burn addresses and the contracts in **`supply-locks.json`** (reviewed by hand; first five: SHIB, PEPE, UNI, LINK, AAVE). Stablecoins of every peg count as existing.
- **More own supply (later that night):** Polkadot (Asset Hub total issuance), Internet Computer (ledger API), Filecoin (Filfox: released minus burned and protocol-locked), Hyperliquid (total minus future emissions, locked contributor tokens, the HyperEVM mirror and burned = its API's circulating), Stellar (total minus upgrade reserve and fee pool, when the dashboard gives them). Tokens reviewed: also Curve, Lido, BAT, SPX6900 and Nexo (10 in all; UNI's 116.5M burned and PEPE's 6.9T burned are subtracted). Solana, Celestia, Avalanche and Aptos still under review.
- **Still more own supply:** XRP (ledger total minus Ripple's escrows, listed in its xrp-ledger.toml: 99.99B − 30.5B), Decred (dcrdata), Stacks (Hiro), Akash (bank total), Theta (explorer), Sui (total minus the stake subsidy fund). Stats page listing-rules text no longer mentions venues.
- **Second sources** for supply (Blockstream, litecoinspace.org, BlockCypher) with a stats row.
- **New-coin discovery:** tickers TrueCap doesn't list that trade $100k+/day on 2+ checked exchanges (`newCoinCandidates`, stats row).
- **/verified-supply:** the supply definition, reviewed tokens, and how projects submit locked contracts.
- **The 2-venue rule is gone** (`rules.venueWarning: false`); How it works and the site footer rewritten.

- `listing.rules.removeNowUntil` (2027-01-05): until then failing coins are removed at once, backdated past the normal grace so they don't come back.
- Own supply: Tezos (TzKT circulating); stablecoins of every peg from DefiLlama (euro, gold…); and "every coin in existence" figures (`kind: 'existing'`) for Cosmos, Celestia, Injective, Aptos, Avalanche and Algorand, shown only when `supply.definition` is `existing` (otherwise recorded as `ownExisting`). Stats page row "Own supply: progress".
- Evidence log for the planned report: once a day `DATA_DIR/evidence/<date>.json` (left-out exchanges with reserves, single markets, coin volumes far below the referees, supply differences, DefiLlama's DEX total vs TrueCap's filtered one, delisted count); `/api/evidence` (private).

### Outside sources as tripwires, not the final word (Jan 2, 2027, later)
- **Listing rules:** the referees' volume (CoinGecko, CoinPaprika, CoinMarketCap) only keeps a coin listed while TrueCap's own read of it is incomplete (`ownReadIncomplete`: an exchange it trades on isn't answering, the DEX read is failing, the count is short of exchanges, or fewer than 3 days recorded). Past days' volume on exchanges left out today doesn't count. `listing.rules.refereeAlways` goes back. Coins that now fail get the usual 7-day grace.
- **NonKYC is never dropped** by the reserves check (`reserves.neverDrop`); if it breaks the rule, the stats page shows a warning row.
- **Prices:** TrueCap's exchange-list price (2+ exchanges) is shown even when over 5% from CoinGecko's, within a 50% identity window (`backups.identityPct`); gaps go to `priceFlags`. **Changes:** TrueCap's own 1h/24h/7d are shown even when far from CoinGecko's (`independence.outsideWins` goes back). **Coin volume:** TrueCap's count is shown even when far below the referees' (they count left-out exchanges); far ABOVE still shows the referees' (mixed-up ticker guard). All listed in /api/selfcheck (`volumeFlags`) and the stats page row "Where TrueCap and the outside sites disagree".
- **Listed-tier volume:** TrueCap's own count (exchanges + DEX pools) when it has one, CoinPaprika's otherwise, labeled.
- **Headline volume:** the DEX part is TrueCap's own filtered pool total (`lib/dex.js totalUsd`) instead of DefiLlama's unfiltered total (`volume.dexTotalFrom`).
- **DEX pools:** `dex.maxVolumeToLiquidity` 50 → 25. **Live prices:** identity window `live.maxDiffPct` 10 → 25.
- **Supply:** own figures for Dash, eCash, Groestlcoin (Blockchair), Kaspa (its API) and Ethereum Classic (Blockscout); `supply.maxDiffPct` 10 → 50 so TrueCap's figure wins unless a source looks broken.
- **Coin pages:** "N of 3 checked by TrueCap" with ✓ or "(outside source)" on price, volume and supply; listed coins say which parts are CoinPaprika's. Stats page row "How much is TrueCap's own".

## Added Jan 1, 2027

### Growth and referrals (Jan 1, 2027, later)
- **Single-market limit raised to 10×** (`volume.suspectPairTurnover`): 5× also caught real markets such as Binance SOL and OKX DOGE. **CoinEx removed**: it refuses connections from TrueCap's server and the Frankfurt helper.
- **Where to buy** on every coin page and the XBT page (`/api/where-to-buy/<coin>`): the coin's markets on exchanges that pass the exchange check, biggest first. **`/how-to-buy/<coin>`**: the same list, step-by-step buying, XBT wallets and safety notes, questions (FAQ data for search engines). Both in the sitemap for the top 300 coins.
- **Referral links** (`config.referrals`, off until `enabled` is true): exchange key -> URL or `{ url, perk }`. Shown on the Exchanges page, in Where to buy and on how-to-buy pages, marked "referral link" with a disclosure; never change the order and never shown for an exchange the check leaves out.
- **`/compare/<a>-vs-<b>`** and **`/compare`**: price, market cap, supply, trading and decentralization side by side. One address per pair (XBT first, otherwise the bigger coin first; others redirect). Popular pairs (XBT vs the top PoW and top coins, top coins with each other, PoW coins with each other) are in the sitemap.
- **`/volume-report`** (live) and **`/volume-report/<yyyy-mm>`** (month summaries, from one record a day in DATA_DIR/volume-report.json): exchanges and single markets the exchange check leaves out, with the multiples. Also in "Ready to post".
- **Nostr** (`lib/nostr.js`, `config.nostr`): posts the daily XBT update at 15:00 UTC and the fake volume report on the 1st of each month to 4 relays. The key is made on first start and kept in DATA_DIR/nostr-key.json (or set NOSTR_KEY in Render); the account's npub and the last post's result are on the stats page (Growth row).
- **Stats page:** an Accounts box at the very top, above the data sources (accounts, new in the last 7 days, newest signup, active in 30 days, weekly-email signups).
- **"Buy without an exchange account"** on how-to-buy pages (`config.noAccount`, linked from Where to buy): person-to-person marketplaces (Hodl Hodl, Bisq, RoboSats, Peach, Vexl for SPM; Bisq and RetoSwap for Monero) and instant swap services (Trocador, FixedFloat, ChangeNOW, Godex for the top 150 coins and PoW coins; XBT's own swap services on XBT's page), with US availability and recent incidents noted. Each entry can take a `ref` referral link.
- **TradeOgre** can't be tracked: it was seized by Canadian police (RCMP) on Sept 18, 2025 and no longer operates.
- **Gemini** added to the volume count and the exchange check (it has no all-markets list, so about 40 markets are asked for per refresh, each refreshed every 10 minutes). CoinEx removed, so still 47 exchanges.
- **"Not your keys, not your coins"** notes on the Exchanges page, in Where to buy and on how-to-buy pages: every listed exchange is custodial, including ones that don't ask for ID. **"No ID needed"** tags come from `exchangeNotes.noId` (NonKYC for now).

- **Portfolio** (`/portfolio`): holdings, value, 24-hour change and profit/loss at TrueCap's prices, with backup/restore to a file. Stored only in the visitor's browser (`localStorage` key `truecap.portfolio`); no account. Built from `public/tpl/portfolio.html` inside `public/page.html`.
- **Price alerts** (on the portfolio page, and "Price alert" on every coin page): checked every minute by `public/site.js` while any TrueCap page is open, with a browser notification or an on-page banner. Stored in `truecap.alerts`. Alerts with the site closed (email or phone) would need accounts and an email/push service.
- **Currency choice**: a picker in the header on every page (USD plus 21 currencies). Rates: the European Central Bank's daily reference rates through Frankfurter (`lib/fx.js`, every 6 hours, saved to `DATA_DIR/fx.json`). All money stays in US dollars on the server; pages convert when showing it. Charts stay in US dollars (the coin page says so).
- **Converter** (`/convert`, `/convert/<coin>-to-<currency>`): any coin to any currency or coin. The top 100 coins to USD, EUR and GBP are in the sitemap.
- **Categories** (`/categories`, `/category/<slug>`): coins grouped by the categories in `coin-info.json`, mapped to 27 pages by `lib/categories.js`. Each coin page shows its categories.
- **Exchanges** (`/exchanges`): the exchanges TrueCap reads, ranked by the volume TrueCap counts, with the exchange check's verdict (trading vs order books) and the reason for any left out. Referral links can be switched on later (`config.referrals`); they're marked as sponsored and never change rankings.
- **Trending** (home page): trading surges (today's volume at least twice the coin's average over the previous recorded days, at least $1M), most viewed coins (different visitors per coin page, today and yesterday; shown once at least 5 coins have 3 or more visitors) (a "newly listed" box was tried and removed on Jan 1, 2027).
- **Listing rule change**: too few venues (fewer than 2 with $10,000 a day) no longer removes a coin; it puts a warning on the coin's page (`listing.rules.minVenuesEnforce: false`). The $100,000-a-day rule is unchanged.
- **DEX coverage**: listed-tier coins are now matched to DEX pools too (by CoinPaprika's contract lists), top coins also by CoinGecko's, and coins TrueCap barely sees get their contracts looked up directly on DexPaprika every 3 hours with a lower trade minimum, so stablecoin pools (few, large trades) count (`dex.target*`).
- **API**: new `/api/v1/categories`, `/api/v1/categories/<slug>`, `/api/v1/exchanges`, `/api/v1/trending`, `/api/v1/fx`. Paid keys with higher limits can be added with `API_KEYS` (key=perMinute pairs) on the hosting service; requests send them as `x-api-key`.
- **Ready for monetizing later** (nothing is switched on): `config.referrals` for exchange referral links, `API_KEYS` for a commercial API, and `public/page.html` has an `.ad` style reserved for ad slots.
- **11 more exchanges in the volume count** (Jan 1, 2027): NonKYC, TradeOgre, CoinEx, BitMart, Poloniex, AscendEX, Bitrue (smaller coins, many mined ones, trade mostly there) and Bitvavo, BtcTurk, Coinone, Indodax (big regional exchanges). Each also gets the order-book check (`lib/depth.js`), so any that reports inflated volume is left out automatically. On NonKYC, XBT pairs are skipped (XBT is counted from its own markets). TradeOgre's data service sits behind a bot check that may refuse servers; if so, the stats page shows it as not loading.
- **8 more exchanges** (Jan 1, 2027, second round): Bitso (Mexico), bitbank (Japan), Bitkub (Thailand), Luno (Africa), CEX.IO, Backpack, HashKey Global and BingX, with order-book checks. CoinEx now uses its older all-tickers address (`/v1/market/ticker/all`), since the newer one didn't load. A "newly listed" box on the home page was tried and removed the same day.
- **Single markets checked too** (Jan 1, 2027): the exchange check now also looks at each coin on each exchange. A market reporting more than 10 times (5 until later on Jan 1, 2027) the typical exchange's trading per dollar of orders for that coin (and at least $5M a day) is left out on its own (`volume.suspectPairTurnover`); the stats page lists them under "Single markets left out of volume". First case: Bitrue's BTC/USDT, about $1.2B a day against under $5M of orders within 2%, about 250 times a day (the typical exchange: about 40).
- Binance.US, Korbit and WazirX added; TradeOgre, AscendEX and BitMart removed (they refuse TrueCap's server and the Frankfurt helper).
- **Chart additions** (Jan 1, 2027, from a user's feedback): XBT's 1m to 4h candles now have volume (NonKYC's XBT/USDT market, in XBT: 5m to 4h from NonKYC's candles, 1m from its live trades since the server started); a VWAP line (volume-weighted average price, restarting each UTC day on candles under a day and each month on daily/weekly candles; on any chart with volume); and a Log button for a logarithmic price scale (saved in the browser).
- **Watched addresses** (Jan 1, 2027, portfolio page): XBT and SPM addresses whose balances count in the portfolio. Looked up from the visitor's browser on public explorers (XBT: mempool.kilombino.com, then maveth, lazarus, mempool.guide; SPM: mempool.space, then blockstream.info), so TrueCap's server never sees them. Stored in `truecap.addresses` and included in the backup file.
- **Accounts** (Jan 1, 2027): sign in at `/account` with a 6-digit code emailed through Resend (`RESEND_API_KEY` in Render; sent from login@truecap.net). No passwords. Signed in, the portfolio, alerts and settings are saved to the account (`DATA_DIR/accounts.json`) and show up on any device; watched addresses only if the person ticks "Save my watched addresses too". Codes expire in 10 minutes (5 tries); sessions last 180 days; codes and session tokens are stored only as keyed hashes; a few codes per address and per visitor an hour. Account requests must come from TrueCap's pages (an `x-tc` header). People can sign out or delete their account. A "weekly email" opt-in is saved for the upcoming weekly email. The stats page shows the account count under "Accounts". (`lib/accounts.js`, `public/tpl/account.html`, `public/site.js`.)


## Jan 2, 2027 (early morning): fewer outside sources
- **Own coin list (shadow):** the stats page shows how many coins TrueCap finds on its own (at least $100,000 a day on checked exchanges and DEX pools) and what share of the listed coins that covers. Once it covers nearly all, it can replace CoinGecko's and CoinPaprika's lists as the starting list.
- **What the exchanges say each ticker is** (lib/exchange-assets.js): the public coin lists of Bitget, Gate and KuCoin (name and contract address on each blockchain), read twice a day. Used to check TrueCap's contract addresses (stats row "Contract addresses checked against exchanges") and to name new coins seen on checked exchanges.
- **DEX volume spot checks on the blockchain** (lib/dex-verify.js): every 2 hours, up to 4 of the busiest counted Uniswap/Sushi pools on Ethereum and Base are re-read straight from the chain (every Swap of the last 24 hours) and compared with DexPaprika's figure. Tested by hand on the biggest USDC/ETH pool: 6,190 swaps, $25.8M in a day.
- **Reserves cross-check:** each exchange's own proof-of-reserves total (config reserves.proof, entered by hand: OKX $29.9B, Gate $6.2B, Bybit $17.3B) next to DefiLlama's wallet figure. More than 2x apart is flagged.
- **Supply:** BNB (Binance's figure after burns, 131.5M) and TRON (TronScan, after burns). Reviewed tokens: Compound (COMP) and Quant (QNT).
- TradeOgre note corrected: it was seized by the RCMP in Sept 2025.
- **Fixes after going live (Jan 2, 2027, 4 a.m.):** Sui's old data service was switched off, so Sui's supply now comes from its GraphQL service (10 billion minus about 208 million in the stake subsidy fund). The contract-address check now ignores malformed addresses, accepts a second address TrueCap already knows, and skips mismatches checked by hand (config addressReviewed: USDD, OHM, TEL, RAIN, where the exchanges list old contracts). USDT's newer Optimism contract (USDT0) added to the address book. 18 tokenized funds, gold and dollar tokens reviewed in supply-locks.json (their chain total is their supply; TrueCap's 98% check keeps the outside figure where copies on other chains aren't read yet).
- **XBT gets the same "N of 3 checked" line as every coin** (its own page): price and volume from TrueCap's reads of the exchanges that trade it, supply from the block height and the issuance schedule (shown as an estimate when no explorer answers). DEX spot checks now count the dollar side of a pool (or ether) first and show the full pool address.
- **More supply (Jan 2, 2027, 5 a.m.):** Zcash (the node's count of every pool, minus the protocol's dev-fund lockbox: about 17.04 million), Bitcoin SV (block height and Bitcoin's schedule), Kaia, Conflux, Flare, Terra Classic; IOTA added but waiting on a review of its on-chain timelocks.
- **More supply (Jan 2, 2027, 5 a.m., second batch):** Bittensor (the Subtensor module's total issuance: about 11.90 million TAO), NEO (100 million, from the NEO contract), Beldex (emission minus burned). Added but waiting on a review of chain-enforced vesting: Sei, Cronos (the 70 billion re-issued in 2025), Pi.
- **Listed coins read on their own blockchains (Jan 2, 2027, 5:30 a.m.):** for the ~570 smaller listed coins, contract addresses now come from the exchanges' own coin lists (matched by ticker and name, not CoinPaprika). TrueCap reads each token's total minus burn addresses every 12 hours. Not shown on the site yet (locked contracts need reviewing first), but any coin where CoinPaprika claims more coins in circulation than exist on the chain is flagged on the stats page and saved in the evidence log. Reviewed tokens: dogwifhat (WIF), Useless, Comedian (BAN), Bitget Token (BGB: 1.09 billion burned).
- **Fixes (Jan 2, 2027, 5:40 a.m.):** the DEX spot checks now measure each chain's block time (Base makes a block every 0.2 seconds now, so the old check covered only 2.4 hours of trading on Base). The listed-coin chain check now skips coins with their own blockchain (Flow, Waves, Aleo and others showed up through their wrapped copies) and only reads tokens on a single blockchain with the exact same name at an exchange. The evidence log is rewritten every hour, so each day's file holds its latest state.
- **Checked (Jan 2, 2027, 6 a.m.):** after the block-time fix, all four DEX pools spot-checked on the blockchain match DexPaprika within 2% (Ethereum 101-102%, Base 98-100%). The listed-coin chain row is now labeled "worth a closer look" rather than an error: a token can also have copies minted on another chain (LPT, SLP) or an old version not yet swapped (GLM), so those cases get checked by hand before anything goes in the report.
- **Correction (Jan 2, 2027, 6:20 a.m.):** Quant (QNT) taken back off the reviewed list. Its contract holds 45.47 million QNT, not the 14.6 million expected, so part of it is probably locked in a contract and needs finding first. New "singleChain" mark in supply-locks.json for tokens checked by hand to exist on one blockchain only (dogwifhat, Useless, Comedian): their chain total wins even when an outside site shows more, and such cases go in the evidence log ("outsideSupplyAboveEverythingThatExists"). First case: Comedian (BAN), 962 million on Solana against about 1 billion at the outside sites.
- **Quant reviewed properly (Jan 2, 2027, 6:45 a.m.):** its contract's totalSupply() (45,467,000) is a number written into its 2018 code. Only 24,431,259 QNT were ever created, and 9,550,901 sit at the contract's own address where no function can move them (checked on the chain). New "notMinted" field in supply-locks.json subtracts the never-created part. Result: about 14.88 million. Supply notes now say "locked by code" (vesting, escrow or stuck tokens).
- **Avalanche reviewed (Jan 2, 2027, 7 a.m.):** total supply after burns on all three chains, minus the coins in P-Chain locked outputs (vesting the chain enforces: 25.97 million), from Ava Labs' data service, cross-checked against the P-Chain's own figure. About 445.8 million. Supply notes skip "minus 0 burned" when nothing was burned.
- **How it works page (Jan 2, 2027, 7:45 a.m.):** explains the new checks: impossible outside supply figures, contract addresses checked against the exchanges' coin lists, DEX volume spot-checked on the blockchain, reserves compared with the exchanges' own reports, and "N of 3 checked" on each coin page.
- **REPORT-NOTES.md (Jan 2, 2027, 8 a.m.):** first candidates for the report: Comedian, Mubarak, BankrCoin and Mog Coin, where the outside sites count more coins in circulation than exist on the blockchain (burned tokens not subtracted), plus the cases checked and ruled out.
- **Listed-tier single-chain tokens (Jan 2, 2027, 8:50 a.m.):** a smaller listed coin marked singleChain in supply-locks.json (keyed by its CoinPaprika id) now shows TrueCap's own chain total instead of CoinPaprika's figure, with a ✓ on its page. First two: BankrCoin (bnkr-bankrcoin, Base) and Mubarak (mubarak-mubarak, BNB Chain). Outside figures above the chain total go in the evidence log.
- **Fix (Jan 2, 2027, 9:35 a.m.):** the listed-coin data sent to each coin page now carries the supply source, so single-chain listed tokens (BankrCoin, Mubarak) show TrueCap's own figure with its ✓ on their pages.
