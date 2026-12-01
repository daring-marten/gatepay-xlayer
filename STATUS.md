# GatePay — Status (X Layer TapeOut Accelerate)

Updated: 2026-12-01. Deadline: **2026-12-07 23:59 UTC** (provisional per official page).
Submission form: https://forms.gle/EoDNbxQ65dev1wFd9 (Google Form linked from
https://web3.okx.com/xlayer/build-x-series). Prizes: 1×20,000 + 5×10,000 + 5×6,000 USDT,
paid in stages against milestones; winners face identity checks (KYC-if-winning,
approved by Amara 2026-12-01). Shortlisted teams attend an offline Demo Day.

## Project
**GatePay — Circuit-Gated Agent Payments on X Layer.** Invoice escrow whose
spending policy is compiled into NAND circuits: amount ≤ $500, fee ≤ 1%,
cooldown ≥ 60s, verified payees only. Payments settle only if all four
immutable circuits pass; refusals carry diagnostic bits + audit events.

## Built & verified (all local, $0 spent)
- `circuits/gen_circuits.py` — NAND netlist compiler (comparators, range,
  equality) with constant folding; **every circuit exhaustively verified
  over all 65,536 inputs** before emission. 6 circuits, 38–75 gates each.
- `contracts/` — TapeProcessor (TapeOut-compatible `eval`), GatePayEscrow,
  MockUSD, generated CircuitsData. **27/27 Foundry tests pass**
  (`forge test`, solc 0.8.24).
- `web/` — React + Vite app (policy panel, invoices with live circuit
  previews, Circuit Lab gate tracer with on-chain cross-check, live mainnet
  TapeOut read panel, audit log) + demo relay server. Build succeeds.
- End-to-end on local anvil (chain 1952): deploy → tape out 6 circuits →
  lock policy → seed → invoice $250 paid (248.75 net), $500.10 rejected
  (bit 1), unverified payee rejected (bit 8), cooldown bit 4 confirmed.
- Live mainnet check: real TapeOut processor
  0xb57b56034e2dc25161e2512CfC40b24EA3bee1Fb `eval` verified via eth_call
  (20x pass / 25x fail etc.) — GatePay's interface matches production.
- Git: local repo committed (b2fbb42). Secrets excluded (mode 600).
- Docs: README.md, docs/PITCH.md (form copy), docs/DEMO-SCRIPT.md (≤3 min).

## NOT yet done — needs Amara / parent (in order)
1. **Testnet faucet claim** (browser, ~2 min): claim 0.2 testnet OKB at
   https://web3.okx.com/xlayer/faucet to deployer
   `0xA9ABBC6a4c96Fd25293Bc64d0775373A158aa43c`
   (key in `secrets/deployer.txt`, mode 600, never printed). Zalalena
   (https://faucet.zalalena.com/xlayer, hCaptcha) is the fallback that
   worked via phone takeover for Aevum.
2. **Deploy to X Layer testnet**: `cd web && npm run seed:testnet`
   (deploys + tapes out + seeds + writes config/deployments). Then
   `npm run build && npm run serve` and fill the bracketed addresses in
   docs/PITCH.md.
3. **GitHub repo**: PAT in ~/workspace/github/pat.txt cannot create repos
   ("Resource not accessible by personal access token"). Create
   `daring-marten/gatepay-xlayer` via browser takeover, then push:
   `git remote add origin https://github.com/daring-marten/gatepay-xlayer.git`
   with a repo-scoped PAT, or upload via the logged-in browser.
4. **Demo video** (≤3 min): script ready in docs/DEMO-SCRIPT.md; Amara
   records voice. Note the 60s cooldown when filming.
5. **Submit the Google Form** (browser task) with PITCH.md content before
   2026-12-07 23:59 UTC.

## Honest odds
11 prize spots, $100k pool, but: (a) our processor is TapeOut-*compatible*,
not factory-created — the factory is mainnet-only and we spend $0 real
funds, so the "processor address + circuit ID" we submit are testnet ones;
the mainnet read panel + identical interface mitigate but don't erase this
gap; (b) ViperX (a polished competitor in the same event) is already live
on mainnet with real factory circuits; (c) prizes are milestone-staged,
not lump-sum. Realistic: a credible mid-field entry with a shot at a
6,000 USDT third prize if testnet deploy + video land cleanly; first prize
is a long shot. Zero-cost either way.

## Local dev quickstart
```
anvil --hardfork shanghai --chain-id 1952 &
cd web && npm run seed && npm run build && npm run serve   # :3000
```
Foundry binaries: ~/workspace/aevum/tools/ (forge/cast/anvil).

## Testnet deploy (2026-12-01)
- Faucet: 0.2 tOKB claimed via OKX faucet (device browser) to deployer 0xA9ABBC6a4c96Fd25293Bc64d0775373A158aa43c; verified on-chain.
- First seed run crashed: circuitCount read lagged a block (id -1). Fixed deploy.mjs to poll until count rises; re-ran clean.
- Live on X Layer testnet (chain 1952): TapeProcessor 0xa8c49da62a34f0b52b61328addcb5ee305f89445, MockUSD 0xcd8a7d8a3b7805ea79b2de5ce6c799fab2ed8291, GatePayEscrow 0xa9b9f2ff561498096ba50944657c0ea8a8286446; circuits 0–5 taped out; policy set+locked; payees + 4 demo invoices seeded. deployments.json written.
- GitHub: https://github.com/daring-marten/gatepay-xlayer (public). PAT "muse-push-xlayer" (90d, repo-scoped) at ~/workspace/github/pat-xlayer.txt mode 600, never print.
- Remaining: demo video (script docs/DEMO-SCRIPT.md, Amara's voice), optional live demo URL, submit Google Form https://forms.gle/EoDNbxQ65dev1wFd9 before 2026-12-07 23:59 UTC.

## Demo video (2026-12-01, done — agent-produced per Amara's delegation)
- **Video**: https://raw.githubusercontent.com/daring-marten/gatepay-xlayer/master/docs/media/gatepay-demo.mp4
  (2:47, 1280×720 H.264 + en-US neural VO, 38.6MB). Follows DEMO-SCRIPT.md:
  pay #0, reject #2/#3, create $600 invoice, Circuit Lab 4999→5000→5001 +
  on-chain cross-check, mainnet panel 2000 PASS / 2500 REJECT, audit log.
  Recorded headless (Playwright + fake cursor) against a fresh testnet
  deployment; VO synthesized (en-US-GuyNeural, loudnorm −16 LUFS).
- **Current live testnet deployment** (re-seeded 2026-12-01 for the recording;
  the 0xa8c4… set above was superseded): TapeProcessor
  0xaa533c22ae13200606f061183c80c2494f0507fd, MockUSD
  0xa552dba42207910767accdec7cd8336d1f9b93b1, GatePayEscrow
  0x057977a871042201d4596dc6b85b5077381468da; circuits 0–5, policy locked.
  Post-recording state: invoice #0 Paid, #4 ($600) created, #2/#3 Open.
  PITCH.md carries these addresses + the video URL. [DEMO URL] still open.
- Three demo-path bugs found + fixed during production (commit a0e7697):
  chain.js packedHex decode for the Lab; relay reads attemptPay outcome
  from receipt logs (state re-read lagged and misreported a settled
  payment); audit-log scan chunked to the RPC's 100-block eth_getLogs cap.
- Remaining: submit the Google Form (parent, browser task) before
  2026-12-07 23:59 UTC; decide [DEMO URL] (leave blank or host the app).
