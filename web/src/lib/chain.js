import { createPublicClient, defineChain, http } from "viem";
import abis from "./abis.json";

export { abis };

export async function loadConfig() {
  const r = await fetch("/config.json");
  if (!r.ok) throw new Error("config.json not found — run the seed script first");
  return r.json();
}

export function chainOf(cfg) {
  return defineChain({
    id: cfg.chainId,
    name: cfg.name,
    nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });
}

export function publicClient(cfg) {
  return createPublicClient({ chain: chainOf(cfg), transport: http(cfg.rpcUrl) });
}

export function mainnetClient(cfg) {
  const chain = defineChain({
    id: 196,
    name: "X Layer Mainnet",
    nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
    rpcUrls: { default: { http: [cfg.mainnetTapeOut.rpcUrl] } },
  });
  return createPublicClient({ chain, transport: http(cfg.mainnetTapeOut.rpcUrl) });
}

export const fmtUSD = (base) => {
  const n = Number(base) / 1e6;
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const shortAddr = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

export const BIT_LABELS = [
  { bit: 1, key: "amount", label: "Amount over $500.00 cap" },
  { bit: 2, key: "fee", label: "Fee over 1.00% cap" },
  { bit: 4, key: "cooldown", label: "Less than 60s since last payment" },
  { bit: 8, key: "tier", label: "Payee not verified (tier 0)" },
];

export function decodeBits(bits) {
  return BIT_LABELS.filter((b) => (bits & b.bit) !== 0).map((b) => b.label);
}

/// Decode the packed gate bytes (uint16 LE pairs) into [[a, b], ...].
export function decodeGates(packedHex) {
  const hex = packedHex.startsWith("0x") ? packedHex.slice(2) : packedHex;
  const gates = [];
  for (let i = 0; i + 8 <= hex.length; i += 8) {
    const a = parseInt(hex.slice(i + 2, i + 4) + hex.slice(i, i + 2), 16);
    const b = parseInt(hex.slice(i + 6, i + 8) + hex.slice(i + 4, i + 6), 16);
    gates.push([a, b]);
  }
  return gates;
}

/// Evaluate a NAND netlist in JS, mirroring TapeProcessor.eval exactly.
/// Returns { nodes, output } where nodes[i] is the value of node i.
export function evalNetlist(circuit, value) {
  if (!circuit.gates) circuit.gates = decodeGates(circuit.packedHex);
  const nodes = [];
  for (let i = 0; i < circuit.inputWidth; i++) nodes.push((value >> i) & 1);
  for (const [a, b] of circuit.gates) nodes.push(1 - (nodes[a] & nodes[b]));
  return { nodes, output: nodes[circuit.outputs[0]] };
}

export function encode16(value) {
  const v = Math.min(Math.max(0, Math.floor(value)), 65535);
  return "0x" + (v & 0xff).toString(16).padStart(2, "0") + ((v >> 8) & 0xff).toString(16).padStart(2, "0");
}

export async function postAction(body) {
  const r = await fetch("/api/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `action failed (${r.status})`);
  return data;
}
