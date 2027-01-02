# Report notes: outside figures that can't be right

Working notes for the planned report on CoinGecko / CoinMarketCap / CoinPaprika data. Each case lists what was read,
from where, and when, so anyone can check it. "Checked by hand" means the single-blockchain status was confirmed by
reasoning about how the token was issued; check again on the chain before publishing.

## Supply: more coins "in circulation" than exist

| Coin | Outside figure | What exists on the blockchain | Where read | When | Why the gap |
| --- | --- | --- | --- | --- | --- |
| Comedian (BAN) | ~999.96 million circulating (CoinGecko/CoinPaprika/CMC) | 962.4 million | Solana token supply (mint 9PR7nCP9...pump) | Jan 2, 2027 | Burned tokens not subtracted. Solana only (pump.fun launch). |
| Mubarak (MUBARAK) | 999,999,998 circulating (CoinPaprika) | 971,694,673 (total minus burn addresses) | BNB Chain contract | Jan 2, 2027 | Burned tokens not subtracted. BNB Chain only (four.meme launch): check before publishing. |
| BankrCoin (BNKR) | 99,999,998,709 circulating (CoinPaprika) | 96,536,929,302 (total minus burn addresses) | Base contract | Jan 2, 2027 | Burned tokens not subtracted. Base only: check before publishing. |
| Mog Coin (MOG) | 390,570,144,833,462 circulating (CoinPaprika) | 360,442,075,042,142 (total minus burn addresses) | Ethereum contract | Jan 2, 2027 | Burned tokens not fully subtracted. Copies on other chains are backed by tokens locked on Ethereum, so the Ethereum total covers them: check the bridges before publishing. |

## Not errors (checked and ruled out)

- LPT, SLP, CHR, GLM, DUSK, FLOW, WAVES, ALEO and similar: TrueCap first read a copy or an old version on one chain.
  The outside figures may be right; these are not report material.
- Quant (QNT): the contract's totalSupply() of 45,467,000 is a number in its code. The outside sites' ~14.6-14.9
  million matches what exists (24.43 million created minus 9.55 million stuck at the contract's own address).

## Volume: DexPaprika spot checks

DexPaprika's pool volumes matched the blockchain within 3% on all four pools checked on Jan 2, 2027 (two on
Ethereum, two on Base). No report material there so far.
