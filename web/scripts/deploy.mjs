// Deploy + seed GatePay.
//
// Local demo (default): deploys TapeProcessor + MockUSD + GatePayEscrow to a
// local anvil chain, tapes out the six verified circuits, locks the policy,
// seeds demo payees/invoices, and writes public/config.json.
//
//   anvil --hardfork shanghai --chain-id 1952 &
//   npm run seed
//
// X Layer testnet (1952): same, using the funded deployer key (never printed).
// The deployer needs testnet OKB from https://web3.okx.com/xlayer/faucet
// (0.2 OKB/day) — a browser claim; demo accounts are generated locally and
// funded with tiny amounts of testnet OKB for gas.
//
//   DEPLOYER_KEY_FILE=../../secrets/deployer.txt npm run seed -- --testnet
//
// Env: RPC_URL, CONFIG_PATH (default ../public/config.json).

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, http, parseUnits, parseEther, keccak256, toBytes } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..");
const OUT = join(ROOT, "contracts", "out");
const CONFIG_PATH = process.env.CONFIG_PATH || join(here, "..", "public", "config.json");
const DEPLOYMENTS_PATH = join(ROOT, "deployments.json");
const DEMO_KEYS_PATH = join(ROOT, "secrets", "demo-accounts.json");
const TESTNET = process.argv.includes("--testnet");

const artifact = (f) => JSON.parse(readFileSync(join(OUT, f), "utf8"));
const procArt = artifact("TapeProcessor.sol/TapeProcessor.json");
const usdArt = artifact("MockUSD.sol/MockUSD.json");
const escrowArt = artifact("GatePayEscrow.sol/GatePayEscrow.json");
const manifest = JSON.parse(readFileSync(join(ROOT, "circuits", "netlists", "manifest.json"), "utf8"));

function keyFromCastFile(path) {
  const text = readFileSync(path, "utf8");
  const m = text.match(/Private key:\s*(0x[0-9a-fA-F]{64})/);
  if (!m) throw new Error(`No private key found in ${path}`);
  return m[1];
}

const ANVIL_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", // #0 deployer/owner
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d", // #1 payer
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a", // #2 payee acme
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6", // #3 payee globex
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a", // #4 payee unverified
];

function demoAccounts() {
  if (!TESTNET) {
    return ANVIL_KEYS.map((k) => ({ privateKey: k, address: privateKeyToAccount(k).address }));
  }
  if (existsSync(DEMO_KEYS_PATH)) return JSON.parse(readFileSync(DEMO_KEYS_PATH, "utf8"));
  const accts = Array.from({ length: 5 }, () => {
    const privateKey = generatePrivateKey();
    return { privateKey, address: privateKeyToAccount(privateKey).address };
  });
  writeFileSync(DEMO_KEYS_PATH, JSON.stringify(accts, null, 2), { mode: 0o600 });
  console.log("demo accounts generated ->", DEMO_KEYS_PATH, "(mode 600)");
  return accts;
}

async function main() {
  const rpcUrl = process.env.RPC_URL || (TESTNET ? "https://testrpc.xlayer.tech" : "http://127.0.0.1:8545");
  const probe = createPublicClient({ transport: http(rpcUrl) });
  const chainId = await probe.getChainId();
  if (TESTNET && chainId !== 1952) throw new Error(`expected X Layer testnet 1952, got ${chainId}`);
  const chain = defineChain({
    id: chainId,
    name: TESTNET ? "X Layer Testnet" : "Local Demo Chain",
    nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: TESTNET ? { default: { name: "OKLink", url: "https://www.oklink.com/xlayer-test" } } : undefined,
  });
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  console.log(`chain ${chainId} via ${rpcUrl}`);

  const accts = demoAccounts();
  const deployerKey = TESTNET
    ? keyFromCastFile(process.env.DEPLOYER_KEY_FILE || join(ROOT, "secrets", "deployer.txt"))
    : accts[0].privateKey;
  const deployer = privateKeyToAccount(deployerKey);
  const wallet = (key) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(rpcUrl) });
  const owner = wallet(deployerKey);
  console.log("deployer:", deployer.address);

  if (TESTNET) {
    const bal = await publicClient.getBalance({ address: deployer.address });
    console.log("deployer testnet OKB balance:", bal.toString());
    if (bal === 0n) throw new Error("deployer has 0 testnet OKB — claim from https://web3.okx.com/xlayer/faucet first");
    // fund demo accounts with a little gas money (testnet only)
    for (let i = 1; i < accts.length; i++) {
      const b = await publicClient.getBalance({ address: accts[i].address });
      if (b < parseEther("0.005")) {
        const h = await owner.sendTransaction({ to: accts[i].address, value: parseEther("0.01") });
        await publicClient.waitForTransactionReceipt({ hash: h });
        console.log(`funded demo account ${i} (${accts[i].address}) with 0.01 tOKB`);
      }
    }
  }

  const deploy = async (w, art, args = []) => {
    const hash = await w.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    return { address: receipt.contractAddress, txHash: hash, blockNumber: Number(receipt.blockNumber) };
  };
  const send = async (w, address, abi, functionName, args) => {
    const hash = await w.writeContract({ address, abi, functionName, args });
    return publicClient.waitForTransactionReceipt({ hash });
  };

  const proc = await deploy(owner, procArt);
  console.log("TapeProcessor:", proc.address);
  const usd = await deploy(owner, usdArt);
  console.log("MockUSD:", usd.address);
  const escrow = await deploy(owner, escrowArt, [proc.address, usd.address, deployer.address]);
  console.log("GatePayEscrow:", escrow.address);

  // tape out circuits
  const circuitIds = {};
  let prevCount = 0;
  for (const c of manifest.circuits) {
    await send(owner, proc.address, procArt.abi, "createCircuit", [
      c.name, c.inputWidth, c.outputWidth, c.packedHex, c.outputs,
    ]);
    // testnet RPC can lag a block behind; poll until the count actually rises
    let count = prevCount;
    for (let i = 0; i < 30 && count <= prevCount; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      count = Number(await publicClient.readContract({ address: proc.address, abi: procArt.abi, functionName: "circuitCount" }));
    }
    if (count <= prevCount) throw new Error(`circuitCount did not rise after createCircuit ${c.name}`);
    circuitIds[c.name] = count - 1;
    prevCount = count;
    console.log(`circuit ${c.name} -> id ${circuitIds[c.name]} (${c.gateCount} gates)`);
  }

  // set + lock policy: amount, fee, cooldown, tier
  await send(owner, escrow.address, escrowArt.abi, "setPolicy", [[
    BigInt(circuitIds.amount_le_5000), BigInt(circuitIds.fee_le_100),
    BigInt(circuitIds.cooldown_ge_60), BigInt(circuitIds.tier_ge_1),
  ]]);
  await send(owner, escrow.address, escrowArt.abi, "lockPolicy", []);
  console.log("policy set + locked");

  // seed payees
  const payeeDefs = [
    { idx: 2, name: "Acme Cloud Services", tier: 1 },
    { idx: 3, name: "Globex GmbH", tier: 2 },
    { idx: 4, name: "Unverified LLC", tier: 0 },
  ];
  for (const p of payeeDefs) {
    await send(wallet(accts[p.idx].privateKey), escrow.address, escrowArt.abi, "registerPayee", [p.name]);
    if (p.tier > 0) await send(owner, escrow.address, escrowArt.abi, "setTier", [accts[p.idx].address, p.tier]);
    console.log(`payee ${p.name} (${accts[p.idx].address}) tier ${p.tier}`);
  }

  // payer: faucet + deposit 2,000 tUSD
  const payer = wallet(accts[1].privateKey);
  await send(payer, usd.address, usdArt.abi, "faucet", []);
  await send(payer, usd.address, usdArt.abi, "approve", [escrow.address, parseUnits("100000", 6)]);
  await send(payer, escrow.address, escrowArt.abi, "deposit", [parseUnits("2000", 6)]);
  console.log("payer deposited 2,000 tUSD");

  // sample invoices
  const memo = (s) => keccak256(toBytes(s));
  const samples = [
    { payee: 2, amount: "250", feeBps: 50, memo: "INV-2026-001 cloud hosting" },
    { payee: 3, amount: "499.9", feeBps: 100, memo: "INV-2026-002 data pipeline" },
    { payee: 2, amount: "500.1", feeBps: 50, memo: "INV-2026-003 over cap (demo rejection)" },
    { payee: 4, amount: "120", feeBps: 50, memo: "INV-2026-004 unverified payee (demo rejection)" },
  ];
  for (const s of samples) {
    await send(payer, escrow.address, escrowArt.abi, "createInvoice", [
      accts[s.payee].address, parseUnits(s.amount, 6), s.feeBps, memo(s.memo),
    ]);
    console.log(`invoice: ${s.memo} ($${s.amount})`);
  }

  const config = {
    network: TESTNET ? "xlayer-testnet" : "local",
    chainId,
    name: chain.name,
    rpcUrl,
    explorer: TESTNET ? "https://www.oklink.com/xlayer-test" : null,
    contracts: { processor: proc.address, token: usd.address, escrow: escrow.address },
    circuits: manifest.circuits.map((c) => ({ ...c, id: circuitIds[c.name] })),
    policy: {
      amount: circuitIds.amount_le_5000,
      fee: circuitIds.fee_le_100,
      cooldown: circuitIds.cooldown_ge_60,
      tier: circuitIds.tier_ge_1,
    },
    demo: {
      payer: accts[1].address,
      payees: payeeDefs.map((p) => ({ name: p.name, tier: p.tier, address: accts[p.idx].address })),
      owner: deployer.address,
    },
    mainnetTapeOut: {
      rpcUrl: "https://rpc.xlayer.tech",
      processor: "0xb57b56034e2dc25161e2512CfC40b24EA3bee1Fb",
      circuits: [
        { id: 1, name: "leverage_le", label: "Leverage ≤ 20.00x", scale: 100, unit: "x" },
        { id: 2, name: "slippage_le", label: "Slippage ≤ 2.00%", scale: 1, unit: "bps" },
        { id: 3, name: "drawdown_le", label: "Drawdown ≤ 25.00%", scale: 1, unit: "bps" },
        { id: 4, name: "cooldown_ge", label: "Cooldown ≥ 10s", scale: 1, unit: "s" },
      ],
    },
  };
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  console.log("config written:", CONFIG_PATH);

  const deployments = {
    network: config.network, chainId,
    processor: proc, token: usd, escrow,
    circuitIds, deployedAt: new Date().toISOString(),
  };
  writeFileSync(DEPLOYMENTS_PATH, JSON.stringify(deployments, null, 2));
  console.log("deployments written:", DEPLOYMENTS_PATH);
}

main().catch((e) => { console.error(e); process.exit(1); });
