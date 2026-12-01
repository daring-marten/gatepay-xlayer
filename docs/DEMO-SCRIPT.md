# GatePay — Demo Video Script (≤ 3:00)

Format: screen recording of the live demo + voiceover. Amara records the
voice (his own voice, per standing preference). Record at 1280×720 or
higher, browser zoom 100%, demo already seeded (run `npm run seed` first so
invoices #0–#3 exist and the cooldown is not active — wait 60s after any
test payment before recording).

Total target: ~2:40. Each segment: [time] ACTION — VOICEOVER.

---

**[0:00–0:20] Hero shot (top of page)**
ACTION: Slow scroll from header to hero stats.
VO: "This is GatePay. It lets your AI agent pay invoices — but it cannot
pay outside policy. The spending limits aren't settings. They're NAND
logic circuits, taped out on X Layer."

**[0:20–0:45] The four policy circuits**
ACTION: Scroll to the policy panel; hover each card.
VO: "Four circuits guard every payment. Amount at most five hundred
dollars. Fee at most one percent. At least sixty seconds between payments.
Verified payees only. Each circuit was verified against all sixty-five
thousand inputs before it was taped out — and once taped out, it can
never be edited. Not by me, not by the agent, not by anyone."

**[0:45–1:20] Pay a good invoice, then a bad one**
ACTION: Invoices table. Click "Pay as agent" on invoice #0 ($250, Acme).
Show the success toast + status flip to Paid. Then click Pay on invoice #2
($500.10). Show the rejection toast and the red amount chip.
VO: "Invoice zero: two hundred fifty dollars to a verified payee. All four
circuits pass — paid. Invoice two: five hundred dollars and ten cents.
Ten cents over the cap. The amount circuit outputs zero, and the money
does not move. The agent can't argue with a gate."

**[1:20–1:45] Unverified payee + create your own**
ACTION: Click Pay on invoice #3 (Unverified LLC) → tier rejection. Then use
the create form: $600 to Acme, 50 bps → create → preview chips show amount
failing.
VO: "Unverified payee? Blocked by the tier circuit. And you can try to
break it yourself — create a six-hundred-dollar invoice and watch the
preview refuse it before any money moves."

**[1:45–2:15] Circuit Lab**
ACTION: Scroll to Circuit Lab. Select amount_le_5000, drag the slider from
4999 → 5000 → 5001, showing OUTPUT flip 1 → 0. Click "Cross-check
on-chain" → "matches".
VO: "This is the Circuit Lab. Every NAND gate, evaluated live in your
browser — and cross-checked against the on-chain eval. Five thousand
passes. Five thousand and one does not. The boundary is exactly where the
gates say it is."

**[2:15–2:35] Mainnet TapeOut panel**
ACTION: Scroll to mainnet panel. Set leverage 2000 → Evaluate → PASS.
Set 2500 → REJECT.
VO: "GatePay speaks the same eval interface as production TapeOut
processors. This panel is reading a live TapeOut processor on X Layer
mainnet right now — no wallet, no gas. On mainnet, GatePay binds to
factory-created processors unchanged."

**[2:35–2:50] Audit log + close**
ACTION: Scroll to audit log; end on footer with contract links.
VO: "Every payment and every refusal is on-chain, auditable forever.
GatePay: spending limits your agent can't talk its way past. Built on
X Layer and TapeOut. Thank you."

---

## Recording checklist
- [ ] Fresh seed (`npm run seed` locally or testnet deploy) so invoices are Open
- [ ] Wait ≥60s after the last test payment (cooldown circuit!)
- [ ] Browser: hide bookmarks bar, 100% zoom, dark theme as-is
- [ ] Record voice separately if easier; mux with ffmpeg (H.264 + AAC)
- [ ] Export ≤ 3:00, upload (YouTube unlisted or direct link for the form)
- [ ] Paste the link into docs/PITCH.md placeholders + the Google Form

## Form
Submission form: https://forms.gle/EoDNbxQ65dev1wFd9 (linked from
https://web3.okx.com/xlayer/build-x-series). Deadline 2026-12-07 23:59 UTC.
