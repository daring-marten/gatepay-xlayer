# GatePay — Circuit-Gated Agent Payments on X Layer

**Your AI agent can pay invoices. It cannot pay outside policy.**

GatePay is an invoice escrow whose spending limits are not settings in a
database — they are **NAND logic circuits taped out on-chain**. Every payment
is encoded into four signals (amount, fee, cooldown, payee tier) and
evaluated by immutable circuits on a TapeOut-compatible processor. If any
circuit outputs 0, the money does not move. No admin key, agent bug, or
compromised wallet can override a gate.

Built for the **X Layer TapeOut Accelerate** hackathon (OKX Build X series).

## Why circuits?

Teams increasingly give AI agents wallets to pay for APIs, compute, and
services. The usual guardrails — app-level checks, API-key scopes, "the agent
promises to behave" — all live in software the agent or an attacker can
bypass. TapeOut moves the limit into immutable on-chain logic: the escrow
asks the circuits, and the circuits only compute. They cannot call out, move
funds, or be edited after tape-out.

## How it works

1. **Compile policy to gates.** `circuits/gen_circuits.py` compiles payment
   policy (amount ≤ cap, fee ≤ cap, cooldown ≥ min, tier ≥ 1, ranges,
   equality) into NAND netlists and **verifies every circuit over all 65,536
   inputs** against a reference predicate before emitting it.
2. **Tape out & lock.** Circuits are stored immutably on `TapeProcessor`
   (a TapeOut-compatible processor exposing the same
   `eval(circuitId, bytes)` interface as production TapeOut processors).
   `GatePayEscrow` binds to four circuit IDs; the owner then locks the policy
   forever.
3. **Agents pay, circuits decide.** Anyone may trigger a payment. The escrow
   caps each signal at 65,535 (capping can never flip a verdict — every
   threshold is far below the cap), evaluates the four circuits, and settles
   only on a unanimous pass. Refusals carry diagnostic bits (1=amount,
   2=fee, 4=cooldown, 8=tier) and are written to an on-chain audit log.

## The four policy circuits

| Circuit | Rule | Gates | Fail bit |
|---|---|---|---|
| `amount_le_5000` | amount ≤ $500.00 (units of $0.10) | 41 | 1 |
| `fee_le_100` | fee ≤ 100 bps (1.00%) | 43 | 2 |
| `cooldown_ge_60` | ≥ 60 s since payer's last payment | 38 | 4 |
| `tier_ge_1` | payee verification tier ≥ 1 | 47 | 8 |

Plus two showcase circuits in the Circuit Lab: `amount_range_100_5000`
($10–$500 range) and `currency_eq_840` (ISO 4217 USD code).

## Contracts

- `TapeProcessor.sol` — immutable NAND circuit store + evaluator.
  `eval(uint256, bytes) → bytes`, little-endian bit packing, forward-only
  DAG validation at tape-out time. Interface-compatible with real TapeOut
  processors on X Layer mainnet.
- `GatePayEscrow.sol` — payee registry, payer vaults, invoices,
  circuit-gated settlement (`attemptPay` with audit events, `pay` with
  revert), `preview` dry-run for UIs.
- `MockUSD.sol` — valueless 6-decimal test stablecoin with faucet (testnet).

27 Foundry tests cover circuit boundaries, a strided sweep against integer
reference, happy-path settlement, every rejection bit, cooldown timing,
capping safety, and policy immutability.

## Web app

- **Policy panel** — the four circuits in plain English.
- **Invoices** — live per-circuit preview chips; "Pay as agent" settles or
  shows exactly which circuits refused.
- **Circuit Lab** — pick any circuit, dial a value, watch every NAND gate
  evaluate, then cross-check against the on-chain `eval`.
- **Mainnet TapeOut panel** — reads the live ViperX Risk Guardian processor
  on X Layer mainnet (chain 196) directly from your browser: the same
  `eval` interface, real production circuits, no wallet or gas.
- **Audit log** — every deposit, payment, and rejection from chain events.

## Run it

```bash
# contracts
cd contracts && forge test

# local demo chain + seed + web
anvil --hardfork shanghai --chain-id 1952 &
cd ../web && npm install && npm run gen-abi && npm run seed && npm run build && npm run serve
# -> http://localhost:3000

# X Layer testnet (needs testnet OKB from https://web3.okx.com/xlayer/faucet)
npm run seed:testnet
```

## Mainnet path

The escrow binds to any contract exposing TapeOut's `eval` interface. On
X Layer mainnet it can point at factory-created TapeOut processors unchanged;
the circuit generator already emits TapeOut-style netlists ready to tape out.
The web app's mainnet panel proves the interface against a live production
processor today.

## Revenue model

GatePay charges a protocol fee (itself capped by circuit at 1%) on settled
payments, plus per-vault SaaS pricing for teams running agent payment
policies. Target users: AI-agent operators, API/compute marketplaces, and
finance teams that need hard, auditable spending limits for autonomous
payers.

MIT licensed. Testnet demo funds are valueless.
