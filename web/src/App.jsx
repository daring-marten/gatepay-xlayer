import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseEventLogs } from "viem";
import {
  abis, loadConfig, publicClient, mainnetClient, fmtUSD, shortAddr,
  BIT_LABELS, decodeBits, evalNetlist, encode16, postAction,
} from "./lib/chain.js";

const STATUS = ["Open", "Paid", "Cancelled"];

function NandMark({ size = 30 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M6 6h8a10 10 0 0 1 0 20H6z" stroke="currentColor" strokeWidth="2.4" fill="none" />
      <circle cx="26.5" cy="16" r="2.6" stroke="currentColor" strokeWidth="2.4" fill="none" />
      <path d="M1.5 11h4.5M1.5 21h4.5M29 16h1.5" stroke="currentColor" strokeWidth="2.4" />
    </svg>
  );
}

function Chip({ ok, label }) {
  return <span className={`chip ${ok ? "ok" : "bad"}`}>{ok ? "✓" : "✕"} {label}</span>;
}

export default function App() {
  const [cfg, setCfg] = useState(null);
  const [err, setErr] = useState(null);
  const [vault, setVault] = useState(null);
  const [payees, setPayees] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [previews, setPreviews] = useState({});
  const [events, setEvents] = useState([]);
  const [busy, setBusy] = useState(null);
  const [toast, setToast] = useState(null);
  const [form, setForm] = useState({ payeeIdx: 0, amount: "180", feeBps: 50, memo: "" });
  const [labCircuit, setLabCircuit] = useState(0);
  const [labValue, setLabValue] = useState(5000);
  const [labChain, setLabChain] = useState(null);
  const [mainnetVals, setMainnetVals] = useState({ 1: 2000, 2: 200, 3: 2500, 4: 10 });
  const [mainnetOut, setMainnetOut] = useState({});
  const clientRef = useRef(null);

  const notify = (msg, kind = "ok") => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 6000);
  };

  const refresh = useCallback(async (c) => {
    const pub = clientRef.current;
    const E = c.contracts.escrow;
    const [bal, pCount, iCount] = await Promise.all([
      pub.readContract({ address: E, abi: abis.escrow, functionName: "vaultBalance", args: [c.demo.payer] }),
      pub.readContract({ address: E, abi: abis.escrow, functionName: "payeeCount" }),
      pub.readContract({ address: E, abi: abis.escrow, functionName: "invoiceCount" }),
    ]);
    setVault(bal);
    const ps = [];
    for (let i = 0; i < Number(pCount); i++) {
      const addr = await pub.readContract({ address: E, abi: abis.escrow, functionName: "payeeList", args: [BigInt(i)] });
      const [name, tier, registered] = await pub.readContract({ address: E, abi: abis.escrow, functionName: "payees", args: [addr] });
      const tBal = await pub.readContract({ address: c.contracts.token, abi: abis.token, functionName: "balanceOf", args: [addr] });
      ps.push({ address: addr, name, tier: Number(tier), registered, balance: tBal });
    }
    setPayees(ps);
    const invs = [];
    const prev = {};
    for (let i = 0; i < Number(iCount); i++) {
      const inv = await pub.readContract({ address: E, abi: abis.escrow, functionName: "invoices", args: [BigInt(i)] });
      invs.push({ id: i, payer: inv[0], payee: inv[1], amount: inv[2], feeBps: Number(inv[3]), status: Number(inv[5]) });
      if (Number(inv[5]) === 0) {
        const [ok, bits, results] = await pub.readContract({ address: E, abi: abis.escrow, functionName: "preview", args: [BigInt(i)] });
        prev[i] = { ok, bits: Number(bits), results: [...results] };
      }
    }
    setInvoices(invs);
    setPreviews(prev);
    // audit log: last 1000 blocks of escrow events. The public testnet RPC
    // caps eth_getLogs at a 100-block range, so scan in chunks.
    try {
      const head = await pub.getBlockNumber();
      const WINDOW = 1000n, CHUNK = 100n;
      const from = head > WINDOW ? head - WINDOW : 0n;
      const ranges = [];
      for (let s = from; s <= head; s += CHUNK) ranges.push([s, s + CHUNK - 1n > head ? head : s + CHUNK - 1n]);
      const chunks = await Promise.all(
        ranges.map(([f, t]) => pub.getLogs({ address: E, fromBlock: f, toBlock: t }).catch(() => []))
      );
      const logs = parseEventLogs({ abi: abis.escrow, logs: chunks.flat() });
      setEvents(logs.slice(-14).reverse());
    } catch { /* log scan is best-effort */ }
  }, []);

  useEffect(() => {
    loadConfig()
      .then((c) => {
        setCfg(c);
        clientRef.current = publicClient(c);
        return refresh(c);
      })
      .catch((e) => setErr(e.message));
  }, [refresh]);

  const act = async (label, body, doneMsg) => {
    setBusy(label);
    try {
      const r = await postAction(body);
      notify(doneMsg(r));
      await refresh(cfg);
    } catch (e) {
      notify(e.message, "bad");
    } finally {
      setBusy(null);
    }
  };

  const payInvoice = (id) =>
    act(`pay-${id}`, { kind: "attemptPay", invoiceId: id }, (r) =>
      r.paid ? `Invoice #${id} paid — all four circuits passed.` : `Invoice #${id} blocked by circuits: ${decodeBits(r.bits).join("; ")}`
    );

  const createInvoice = () => {
    const payee = payees[form.payeeIdx];
    if (!payee) return;
    act("create", { kind: "createInvoice", payee: payee.address, amount: form.amount, feeBps: Number(form.feeBps), memo: form.memo || `INV-${Date.now()}` },
      () => "Invoice created. Try paying it — the circuits decide.");
  };

  const deposit = () => act("deposit", { kind: "deposit", amount: "500" }, () => "Deposited 500 tUSD into the vault.");

  const lab = useMemo(() => {
    if (!cfg) return null;
    const c = cfg.circuits[labCircuit];
    return { circuit: c, ...evalNetlist(c, labValue) };
  }, [cfg, labCircuit, labValue]);

  const checkLabOnChain = async () => {
    const c = cfg.circuits[labCircuit];
    const r = await clientRef.current.readContract({
      address: cfg.contracts.processor, abi: abis.processor, functionName: "eval",
      args: [BigInt(c.id), encode16(labValue)],
    });
    setLabChain({ value: labValue, circuitId: c.id, out: parseInt(r.slice(2, 4), 16) & 1 });
  };

  const checkMainnet = async () => {
    const mc = mainnetClient(cfg);
    const out = {};
    for (const c of cfg.mainnetTapeOut.circuits) {
      try {
        const r = await mc.readContract({
          address: cfg.mainnetTapeOut.processor, abi: abis.processor, functionName: "eval",
          args: [BigInt(c.id), encode16(mainnetVals[c.id])],
        });
        out[c.id] = parseInt(r.slice(2, 4), 16) & 1;
      } catch { out[c.id] = null; }
    }
    setMainnetOut(out);
  };

  if (err) return <div className="fatal">Could not load GatePay: {err}</div>;
  if (!cfg) return <div className="fatal">Loading GatePay…</div>;

  const totalGates = cfg.circuits.reduce((s, c) => s + c.gateCount, 0);
  const policyCircuits = cfg.circuits.filter((c) => Object.values(cfg.policy).includes(c.id));
  const explorer = cfg.explorer;

  return (
    <div className="app">
      <header>
        <div className="brand">
          <span className="mark"><NandMark /></span>
          <div>
            <h1>GatePay</h1>
            <p>Circuit-gated agent payments on X Layer</p>
          </div>
        </div>
        <div className="net">
          <span className="dot" /> {cfg.name} · chain {cfg.chainId}
          <span className="net-sub">TapeOut-compatible NAND processor</span>
        </div>
      </header>

      <section className="hero">
        <h2>Your AI agent can pay invoices.<br />It cannot pay <em>outside policy</em>.</h2>
        <p>
          GatePay is an invoice escrow whose spending limits are not settings in a database —
          they are <strong>NAND logic circuits taped out on-chain</strong>. Every payment is encoded
          into four signals and evaluated by immutable circuits. If any circuit outputs 0, the
          money does not move. No admin key, agent bug, or compromised wallet can override a gate.
        </p>
        <div className="stats">
          <div><strong>{cfg.circuits.length}</strong><span>circuits taped out</span></div>
          <div><strong>{totalGates}</strong><span>NAND gates total</span></div>
          <div><strong>65,536</strong><span>inputs verified per circuit</span></div>
          <div><strong>4</strong><span>policy checks per payment</span></div>
        </div>
      </section>

      <section>
        <h3>The policy — four circuits guard every payment</h3>
        <div className="grid4">
          {policyCircuits.map((c, i) => (
            <article key={c.id} className="card policy">
              <div className="policy-top">
                <span className="bit">bit {BIT_LABELS[i].bit}</span>
                <span className="cid">circuit #{c.id}</span>
              </div>
              <h4>{c.name}</h4>
              <p>{c.description}</p>
              <footer>{c.gateCount} NAND gates · immutable</footer>
            </article>
          ))}
        </div>
        <p className="note">
          Signals are capped at 65,535 before encoding, and every threshold sits far below the cap —
          so capping can never flip a verdict. A payment that fails any circuit reverts with
          diagnostic bits naming each failed check.
        </p>
      </section>

      <section className="cols">
        <div className="card">
          <h3>Payer vault</h3>
          <p className="big">{vault !== null ? fmtUSD(vault) : "—"} <span>tUSD</span></p>
          <p className="muted">Demo payer {shortAddr(cfg.demo.payer)} · funds sit in escrow until a payment passes all four circuits.</p>
          <button onClick={deposit} disabled={busy === "deposit"}>{busy === "deposit" ? "Depositing…" : "Deposit 500 tUSD (demo)"}</button>
        </div>
        <div className="card">
          <h3>Payees</h3>
          <table>
            <thead><tr><th>Name</th><th>Tier</th><th>Received</th></tr></thead>
            <tbody>
              {payees.map((p) => (
                <tr key={p.address}>
                  <td>{p.name}<br /><span className="muted small">{shortAddr(p.address)}</span></td>
                  <td>{p.tier >= 1 ? <span className="tier ok">verified · {p.tier}</span> : <span className="tier bad">unverified · 0</span>}</td>
                  <td>{fmtUSD(p.balance)} tUSD</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">The tier circuit blocks payments to unverified payees — try invoice #3 below.</p>
        </div>
      </section>

      <section>
        <h3>Invoices — the circuits decide</h3>
        <div className="card">
          <table className="inv">
            <thead><tr><th>#</th><th>Payee</th><th>Amount</th><th>Fee</th><th>Circuit preview</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {invoices.map((inv) => {
                const p = previews[inv.id];
                const payeeName = payees.find((x) => x.address.toLowerCase() === inv.payee.toLowerCase())?.name || shortAddr(inv.payee);
                return (
                  <tr key={inv.id}>
                    <td>{inv.id}</td>
                    <td>{payeeName}</td>
                    <td>${fmtUSD(inv.amount)}</td>
                    <td>{(inv.feeBps / 100).toFixed(2)}%</td>
                    <td>
                      {p ? (
                        <span className="chips">
                          {p.results.map((r, i) => <Chip key={i} ok={r} label={BIT_LABELS[i].key} />)}
                        </span>
                      ) : <span className="muted">—</span>}
                    </td>
                    <td><span className={`status s${inv.status}`}>{STATUS[inv.status]}</span></td>
                    <td>
                      {inv.status === 0 && (
                        <button className="pay" onClick={() => payInvoice(inv.id)} disabled={busy === `pay-${inv.id}`}>
                          {busy === `pay-${inv.id}` ? "Evaluating…" : "Pay as agent"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="create">
            <select value={form.payeeIdx} onChange={(e) => setForm({ ...form, payeeIdx: Number(e.target.value) })}>
              {payees.map((p, i) => <option key={p.address} value={i}>{p.name}</option>)}
            </select>
            <input type="number" step="0.1" min="0.1" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} aria-label="Amount in tUSD" />
            <span className="unit">tUSD</span>
            <input type="number" step="1" min="0" max="10000" value={form.feeBps} onChange={(e) => setForm({ ...form, feeBps: e.target.value })} aria-label="Fee in basis points" />
            <span className="unit">bps fee</span>
            <button onClick={createInvoice} disabled={busy === "create"}>{busy === "create" ? "Creating…" : "Create invoice"}</button>
          </div>
          <p className="muted small">Tip: create a $600 invoice or a 200 bps fee and watch the circuits refuse it. Amounts must be in whole $0.10 steps.</p>
        </div>
      </section>

      <section>
        <h3>Circuit Lab — watch the gates think</h3>
        <div className="card lab">
          <div className="lab-controls">
            <select value={labCircuit} onChange={(e) => { setLabCircuit(Number(e.target.value)); setLabChain(null); }}>
              {cfg.circuits.map((c, i) => <option key={c.id} value={i}>#{c.id} {c.name} — {c.gateCount} gates</option>)}
            </select>
            <input type="range" min="0" max="65535" value={labValue} onChange={(e) => setLabValue(Number(e.target.value))} />
            <input type="number" min="0" max="65535" value={labValue} onChange={(e) => setLabValue(Math.min(65535, Math.max(0, Number(e.target.value))))} />
            <button onClick={checkLabOnChain}>Cross-check on-chain</button>
          </div>
          {lab && (
            <>
              <p className="lab-desc">{lab.circuit.description}</p>
              <div className="lab-out">
                <span>input <strong>{labValue}</strong> (0x{labValue.toString(16).padStart(4, "0")})</span>
                <span className={`verdict ${lab.output ? "ok" : "bad"}`}>{lab.output ? "OUTPUT 1 — PASS" : "OUTPUT 0 — REJECT"}</span>
                {labChain && labChain.value === labValue && labChain.circuitId === lab.circuit.id && (
                  <span className="muted">on-chain eval: {labChain.out} {labChain.out === lab.output ? "✓ matches" : "✕ MISMATCH"}</span>
                )}
              </div>
              <div className="gates">
                {lab.circuit.gates.map(([a, b], gi) => {
                  const nodeIdx = lab.circuit.inputWidth + gi;
                  const isOut = nodeIdx === lab.circuit.outputs[0];
                  return (
                    <div key={gi} className={`gate ${isOut ? "final" : ""}`}>
                      <span className="gname">n{nodeIdx}</span>
                      <span className="gexpr">NAND(n{a}={lab.nodes[a]}, n{b}={lab.nodes[b]})</span>
                      <span className={`gval v${lab.nodes[nodeIdx]}`}>{lab.nodes[nodeIdx]}</span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>

      <section>
        <h3>Live on X Layer mainnet — real TapeOut circuits</h3>
        <div className="card">
          <p className="muted">
            GatePay's processor speaks the same <code>eval(circuitId, bytes)</code> interface as production
            TapeOut processors. Below, your browser reads the live ViperX Risk Guardian processor on
            X Layer mainnet (chain 196) — no wallet, no gas, pure circuit evaluation.
          </p>
          <div className="grid4">
            {cfg.mainnetTapeOut.circuits.map((c) => (
              <div key={c.id} className="mcircuit">
                <h4>{c.label}</h4>
                <p className="muted small">circuit #{c.id} · {c.name}</p>
                <input type="number" value={mainnetVals[c.id]} onChange={(e) => setMainnetVals({ ...mainnetVals, [c.id]: Number(e.target.value) })} />
                <span className="unit">{c.scale === 100 ? "×100 (e.g. 2000 = 20.00x)" : c.unit}</span>
                {mainnetOut[c.id] !== undefined && (
                  <span className={`verdict ${mainnetOut[c.id] ? "ok" : "bad"}`}>{mainnetOut[c.id] === null ? "read failed" : mainnetOut[c.id] ? "PASS" : "REJECT"}</span>
                )}
              </div>
            ))}
          </div>
          <button onClick={checkMainnet}>Evaluate on mainnet</button>
          <span className="muted small"> processor {shortAddr(cfg.mainnetTapeOut.processor)} · read-only eth_call</span>
        </div>
      </section>

      <section>
        <h3>Audit log</h3>
        <div className="card log">
          {events.length === 0 && <p className="muted">No events yet in the scanned window.</p>}
          {events.map((e, i) => (
            <div key={i} className="logrow">
              <span className={`ev ${e.eventName}`}>{e.eventName}</span>
              <span className="muted small">
                block {e.blockNumber?.toString()}
                {e.args?.id !== undefined && ` · invoice #${e.args.id}`}
                {e.args?.diagnosticBits !== undefined && ` · bits ${e.args.diagnosticBits} (${decodeBits(Number(e.args.diagnosticBits)).join("; ")})`}
                {e.args?.netAmount !== undefined && ` · net $${fmtUSD(e.args.netAmount)}`}
                {e.args?.amount !== undefined && e.eventName === "Deposited" && ` · $${fmtUSD(e.args.amount)}`}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="how">
        <h3>How it works</h3>
        <ol>
          <li><strong>Compile policy to gates.</strong> Amount caps, fee caps, cooldowns and payee tiers are compiled into NAND netlists by an open-source generator that verifies every circuit over all 65,536 inputs before it is taped out.</li>
          <li><strong>Tape out &amp; lock.</strong> Circuits are stored immutably on a TapeOut-compatible processor; the escrow binds to four circuit IDs and the policy is locked forever.</li>
          <li><strong>Agents pay, circuits decide.</strong> Any caller may trigger a payment. The escrow encodes the four signals, evaluates the circuits on-chain, and settles only on a unanimous pass — with diagnostic bits and an audit event on every refusal.</li>
        </ol>
      </section>

      <footer>
        <p>
          Contracts: processor {explorer ? <a href={`${explorer}/address/${cfg.contracts.processor}`} target="_blank" rel="noreferrer">{shortAddr(cfg.contracts.processor)}</a> : shortAddr(cfg.contracts.processor)} ·
          escrow {explorer ? <a href={`${explorer}/address/${cfg.contracts.escrow}`} target="_blank" rel="noreferrer">{shortAddr(cfg.contracts.escrow)}</a> : shortAddr(cfg.contracts.escrow)} ·
          token {shortAddr(cfg.contracts.token)}
        </p>
        <p className="muted small">
          Built for the X Layer TapeOut Accelerate hackathon. Testnet demo with valueless tUSD.
          The escrow binds to any processor exposing TapeOut's <code>eval</code> interface — on mainnet
          it can point at factory-created TapeOut processors unchanged.
        </p>
      </footer>

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}
