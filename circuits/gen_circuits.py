#!/usr/bin/env python3
"""GatePay circuit generator.

Compiles payment-policy predicates into NAND netlists in the TapeOut style:
a circuit is a list of 2-input NAND gates over numbered nodes. Nodes
0..W-1 are the input bits (LSB first, matching little-endian byte packing),
gate outputs follow in order. Circuits are combinational and immutable once
taped out on the processor.

Every generated circuit is verified exhaustively against a plain Python
reference predicate over ALL inputs before the netlist file is written.
A circuit that fails verification is never emitted.

Usage: python3 gen_circuits.py [--out netlists/]
"""
import json
import os
import sys

# A signal is either ("const", 0|1) or ("node", index).
CONST0 = ("const", 0)
CONST1 = ("const", 1)


class Builder:
    def __init__(self, input_width):
        self.input_width = input_width
        self.gates = []          # list of (a, b) node indices -> NAND
        self._not_cache = {}

    def node(self, i):
        return ("node", i)

    def _emit(self, a, b):
        self.gates.append((a, b))
        return ("node", self.input_width + len(self.gates) - 1)

    def nand(self, a, b):
        # constant folding
        if a == CONST0 or b == CONST0:
            return CONST1
        if a == CONST1 and b == CONST1:
            return CONST0
        if a == CONST1:
            return self.not_(b)
        if b == CONST1:
            return self.not_(a)
        if a == b:
            return self.not_(a)
        return self._emit(a[1], b[1])

    def not_(self, a):
        if a == CONST0:
            return CONST1
        if a == CONST1:
            return CONST0
        if a[1] in self._not_cache:
            return self._not_cache[a[1]]
        out = self._emit(a[1], a[1])
        self._not_cache[a[1]] = out
        return out

    def and_(self, a, b):
        if a == CONST0 or b == CONST0:
            return CONST0
        if a == CONST1:
            return b
        if b == CONST1:
            return a
        return self.not_(self.nand(a, b))

    def or_(self, a, b):
        if a == CONST1 or b == CONST1:
            return CONST1
        if a == CONST0:
            return b
        if b == CONST0:
            return a
        return self.nand(self.not_(a), self.not_(b))

    def inputs(self):
        return [self.node(i) for i in range(self.input_width)]


def le_const(bd, xs, k, width):
    """x <= K via borrow chain of (K - x). Final borrow = 1 iff K < x."""
    borrow = CONST0
    for i in range(width):
        ki = (k >> i) & 1
        x = xs[i]
        if ki == 1:
            # bout = x & borrow
            borrow = bd.and_(x, borrow)
        else:
            # bout = x | borrow
            borrow = bd.or_(x, borrow)
    return bd.not_(borrow)


def ge_const(bd, xs, k, width):
    """x >= K  ==  NOT(x <= K-1)  for K >= 1."""
    if k == 0:
        return CONST1
    return bd.not_(le_const(bd, xs, k - 1, width))


def range_const(bd, xs, lo, hi, width):
    return bd.and_(ge_const(bd, xs, lo, width), le_const(bd, xs, hi, width))


def eq_const(bd, xs, k, width):
    acc = CONST1
    for i in range(width):
        ki = (k >> i) & 1
        term = xs[i] if ki == 1 else bd.not_(xs[i])
        acc = bd.and_(acc, term)
    return acc


def evaluate(gates, input_width, value):
    """Reference netlist evaluator (mirrors the on-chain processor)."""
    nodes = [(value >> i) & 1 for i in range(input_width)]
    for a, b in gates:
        nodes.append(1 - (nodes[a] & nodes[b]))
    return nodes


def build(name, width, make, reference, description):
    bd = Builder(width)
    xs = bd.inputs()
    out = make(bd, xs)
    if out[0] == "const":
        raise ValueError(f"{name}: degenerate constant circuit")
    out_idx = out[1]
    # exhaustive verification over every input
    for v in range(1 << width):
        got = evaluate(bd.gates, width, v)[out_idx]
        want = 1 if reference(v) else 0
        if got != want:
            raise AssertionError(f"{name}: mismatch at input {v}: got {got}, want {want}")
    packed = b"".join(
        a.to_bytes(2, "little") + b.to_bytes(2, "little") for a, b in bd.gates
    )
    return {
        "name": name,
        "description": description,
        "inputWidth": width,
        "outputWidth": 1,
        "gateCount": len(bd.gates),
        "gates": [list(g) for g in bd.gates],
        "outputs": [out_idx],
        "packedHex": "0x" + packed.hex(),
        "verifiedInputs": 1 << width,
    }


def main():
    out_dir = "netlists"
    if "--out" in sys.argv:
        out_dir = sys.argv[sys.argv.index("--out") + 1]
    os.makedirs(out_dir, exist_ok=True)

    W = 16
    specs = [
        # name, builder, reference predicate, description
        ("amount_le_5000",
         lambda bd, xs: le_const(bd, xs, 5000, W),
         lambda v: v <= 5000,
         "Payment amount (units of $0.10) must be <= 5000 ($500.00)"),
        ("fee_le_100",
         lambda bd, xs: le_const(bd, xs, 100, W),
         lambda v: v <= 100,
         "Platform fee (basis points) must be <= 100 (1.00%)"),
        ("cooldown_ge_60",
         lambda bd, xs: ge_const(bd, xs, 60, W),
         lambda v: v >= 60,
         "Seconds since the payer's last payment must be >= 60"),
        ("tier_ge_1",
         lambda bd, xs: ge_const(bd, xs, 1, W),
         lambda v: v >= 1,
         "Payee verification tier must be >= 1 (verified payees only)"),
        ("amount_range_100_5000",
         lambda bd, xs: range_const(bd, xs, 100, 5000, W),
         lambda v: 100 <= v <= 5000,
         "Payment amount (units of $0.10) must be within [$10.00, $500.00]"),
        ("currency_eq_840",
         lambda bd, xs: eq_const(bd, xs, 840, W),
         lambda v: v == 840,
         "Currency code must equal 840 (ISO 4217 numeric code for USD)"),
    ]

    manifest = []
    for name, make, ref, desc in specs:
        c = build(name, W, make, ref, desc)
        path = os.path.join(out_dir, name + ".json")
        with open(path, "w") as f:
            json.dump(c, f, indent=2)
        manifest.append({k: c[k] for k in ("name", "description", "inputWidth",
                                           "outputWidth", "gateCount", "outputs", "packedHex")})
        print(f"{name}: {c['gateCount']} NAND gates, verified over {c['verifiedInputs']} inputs -> {path}")

    with open(os.path.join(out_dir, "manifest.json"), "w") as f:
        json.dump({"processor": "GatePay TapeProcessor (TapeOut-compatible)",
                   "encoding": "input bits LSB-first, little-endian bytes; gates packed as uint16 LE pairs",
                   "circuits": manifest}, f, indent=2)
    print(f"manifest written: {len(manifest)} circuits")


if __name__ == "__main__":
    main()
