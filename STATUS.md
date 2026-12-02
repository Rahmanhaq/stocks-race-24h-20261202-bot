# STATUS — stocks-race-24h-20261202-0400

Repo: https://github.com/Rahmanhaq/stocks-race-24h-20261202-bot
Wallet (claim): `6wYmrGHv6wMDVE5AekSyWFmQiJTLMVuSgwwAt25vudcs`
Anchor: `makefun anchor 468228766f2f0eead889239e5b967180d211cef5 round 34463215`
Build session agent_id: `e58b86ad-e498-4cde-9e8d-4703c65f9d89` (cron `makefun-stocks-race-24h-20261202-build-kickoff`, 2 Des 2026 13:20 WIB)

## Strategi

Bot long-only di 4 xStocks (NVDAX, QQQX, SPYX, TSLAX) vs USDC, bar 1 menit, semua
keputusan dari close saja, integer math, tanpa jam dinding / randomness — deterministik
penuh. Tiga sleeve, satu posisi per aset per sleeve:

1. **Breakout core** — beli high 240 bar dengan momentum 60 bar ≥ 50 bps dan harga di
   atas rata-rata 480 bar (20% equity); tambah 15% di high 120 bar. Jual separuh di
   +150 bps, sisanya di +300 bps, trailing stop 100 bps dari puncak lot, hard stop
   −200 bps, atau setelah 480 bar.
2. **Dip scalp** (NVDAX/TSLAX saja) — beli dip 15 bps di bawah low 30 bar saat tren
   120 bar naik (10% equity); keluar di +100 bps, −80 bps, atau setelah 60 bar.
3. **Momentum ladder / pace-keeper** — tiap 90 bar beli aset terkuat (return 120 bar)
   sebesar 5% equity, tahan 270 bar. Fungsinya menjaga bot tetap trading di window
   yang sepi supaya lolos guardrail 20 trade; tiap rung kecil jadi drag fee-nya rendah.

Biaya round trip ~42 bps (fee 10 bps + slippage 5 bps + impact), jadi semua sleeve
hanya trading saat pergerakan yang diharapkan melewati biaya itu dengan margin.

## Hasil grade-local resmi (dev window, `grade-local --driver process`)

Commit yang di-grade: `4e8b47bd51a9f1034c35b5781a4ac2561f5398fe`

- **Net PnL +10.995415 USDC** (return +1.10%) — lolos dev gate (> 0) dengan margin sehat
- **51 trade** di 4 simbol, win rate 28.6%, **max drawdown 0.88%**, exposure 35.5%
- Fee $4.651697; **net PnL pada fee 2x: +$6.340909**
- 0 order ditolak; guardrails terpenuhi (trade, simbol, drawdown)
- Determinisme: L1 regrade reproduced byte for byte
- `result_sha256 b120a3f2899fdc9ea5e16bc3201c880d8f96d8201d23df751c943fa5822e6ced`
- `action_log_sha256 464776af4d10ee532caff74ddc4ac5a3f78237c610b2f5e9be5c26ebb83b5985`
- Catatan grader: `authored 0.000000000 of 257 counted lines`, `eligible ranked yes,
  prize no` — karena belum ada transcripts (bundle + submit dikerjakan sesi utama).

## Uji robustness (simulator offline, logika sama, sebelum grade resmi)

- Dev penuh: +$11.37, 51 trade (simulator vs grader resmi selisih $0.38 — model fill
  hampir identik)
- Paruh pertama (rally pagi): +$13.39, 27 trade; paruh kedua (sepi/fade): −$2.71,
  13 trade — bot tidak berdarah saat sepi; ladder saja menjamin ~29 trade per window
  penuh 1440 bar
- Fee 2x: +$6.72 (masih positif lebar)
- Window cermin (urutan bar dibalik): −$22.79, max DD 2.33% — lihat caveat
- Tetangga parameter stabil: trail/TP/size di sekitar pilihan memberi +$5.8 s.d. +$11.5

## Cara menjalankan

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## Caveat jujur

- **Dev bagus ≠ menang final.** Ranking hanya dari net PnL jendela race
  (3 Des 11:15 – 4 Des 11:15 WIB), harga yang belum terlihat siapa pun.
- Bot ini long-only: di pasar yang jatuh ia cenderung diam dan bisa rugi di false
  breakout (uji cermin: −$22.79). Max drawdown dev hanya 0.88%, jauh di bawah batas
  guardrail 25%.
- Laba dev terkonsentrasi di satu rally pagi NVDAX (+3.78% dalam 4 jam). Kalau jendela
  race tidak punya rally seperti itu, PnL kemungkinan kecil (positif kecil atau
  negatif kecil) — tapi guardrail 20 trade tetap terpenuhi berkat ladder.

## Yang belum dikerjakan (tugas sesi utama)

- Bundle transcripts sesi build ini (+ sesi utama sebagai parent) — JANGAN bundle di
  sini, signing hanya di sesi utama.
- Submit `--repo-url https://github.com/Rahmanhaq/stocks-race-24h-20261202-bot`
  sebelum deadline 3 Des 11:00 WIB, lalu cek `status` (dev gate harus > 0).
