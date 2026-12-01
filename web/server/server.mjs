// GatePay demo server: serves the built frontend and relays demo actions.
//
//   node server/server.mjs
//
// Env:
//   PORT          listen port (default 3000)
//   CONFIG_PATH   config.json from scripts/deploy.mjs (default ../public/config.json)
//   DEMO_KEYS     path to demo-accounts.json (default ../../secrets/demo-accounts.json)
//   DEPLOYER_KEY_FILE  cast-format key file for the owner key on testnet
//                      (default ../../secrets/deployer.txt)
//
// The relay only ever calls GatePay's own contracts with demo keys, simulates
// every call first, and rate-limits per IP. On the local demo chain it uses
// anvil's public keys; on X Layer testnet it uses the generated demo keys
// (valueless testnet funds only).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, http, parseUnits, parseEventLogs, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import abis from "../src/lib/abis.json" with { type: "json" };

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, "..", "dist");
const CONFIG_PATH = process.env.CONFIG_PATH || join(here, "..", "public", "config.json");
const DEMO_KEYS_PATH = process.env.DEMO_KEYS || join(here, "..", "..", "secrets", "demo-accounts.json");
const DEPLOYER_KEY_FILE = process.env.DEPLOYER_KEY_FILE || join(here, "..", "..", "secrets", "deployer.txt");
const PORT = Number(process.env.PORT || 3000);

const ANVIL_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
];

const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
const chain = defineChain({
  id: config.chainId,
  name: config.name,
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: { default: { http: [config.rpcUrl] } },
});
const publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });

function keyFromCastFile(path) {
  const m = readFileSync(path, "utf8").match(/Private key:\s*(0x[0-9a-fA-F]{64})/);
  if (!m) throw new Error(`No private key in ${path}`);
  return m[1];
}

function demoKeys() {
  if (config.chainId !== 1952 || config.network === "local") return ANVIL_KEYS;
  const accts = JSON.parse(readFileSync(DEMO_KEYS_PATH, "utf8"));
  return [keyFromCastFile(DEPLOYER_KEY_FILE), ...accts.slice(1).map((a) => a.privateKey)];
}

const keys = demoKeys();
const walletFor = (i) =>
  createWalletClient({ account: privateKeyToAccount(keys[i]), chain, transport: http(config.rpcUrl) });
const OWNER = 0, PAYER = 1, AGENT = 4;

const E = config.contracts.escrow;
const T = config.contracts.token;

// --- rate limiting (in memory) ---
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 30;
}

async function send(walletIdx, address, abi, functionName, args) {
  const wallet = walletFor(walletIdx);
  const { request } = await publicClient.simulateContract({
    account: wallet.account, address, abi, functionName, args,
  });
  const hash = await wallet.writeContract(request);
  return publicClient.waitForTransactionReceipt({ hash });
}

async function handleAction(body) {
  switch (body.kind) {
    case "attemptPay": {
      const id = BigInt(body.invoiceId);
      const receipt = await send(AGENT, E, abis.escrow, "attemptPay", [id]);
      // Read the outcome from the receipt logs — a state re-read can lag a
      // block behind the receipt on this RPC and misreport a paid invoice.
      const logs = parseEventLogs({ abi: abis.escrow, logs: receipt.logs });
      const paidLog = logs.find((l) => l.eventName === "InvoicePaid");
      const rejLog = logs.find((l) => l.eventName === "InvoiceRejected");
      const paid = Boolean(paidLog);
      const bits = rejLog ? Number(rejLog.args.diagnosticBits) : 0;
      return { paid, bits, txHash: receipt.transactionHash };
    }
    case "createInvoice": {
      const amount = parseUnits(String(body.amount), 6);
      if (amount % 100000n !== 0n) throw new Error("amount must be in whole $0.10 steps");
      const receipt = await send(PAYER, E, abis.escrow, "createInvoice", [
        body.payee, amount, Number(body.feeBps), keccak256(toBytes(String(body.memo || "invoice"))),
      ]);
      return { txHash: receipt.transactionHash };
    }
    case "deposit": {
      const amount = parseUnits(String(body.amount), 6);
      const payerAddr = privateKeyToAccount(keys[PAYER]).address;
      const bal = await publicClient.readContract({ address: T, abi: abis.token, functionName: "balanceOf", args: [payerAddr] });
      if (bal < amount) await send(PAYER, T, abis.token, "faucet", []);
      const receipt = await send(PAYER, E, abis.escrow, "deposit", [amount]);
      return { txHash: receipt.transactionHash };
    }
    case "setTier": {
      const receipt = await send(OWNER, E, abis.escrow, "setTier", [body.payee, Number(body.tier)]);
      return { txHash: receipt.transactionHash };
    }
    default:
      throw new Error(`unknown action kind: ${body.kind}`);
  }
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

const server = createServer(async (req, res) => {
  const ip = req.socket.remoteAddress || "unknown";
  if (req.method === "POST" && req.url === "/api/action") {
    if (rateLimited(ip)) { res.writeHead(429, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "rate limited" })); }
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 16384) req.destroy(); });
    req.on("end", async () => {
      try {
        const body = JSON.parse(raw);
        const result = await handleAction(body);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: e.shortMessage || e.message || "action failed" }));
      }
    });
    return;
  }
  // static files (dist + config.json)
  let path = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  if (path === "/config.json") path = "/../public/config.json";
  const file = normalize(join(DIST, path));
  if (!file.startsWith(DIST) && !file.endsWith("config.json")) { res.writeHead(403); return res.end(); }
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch {
    try {
      const data = await readFile(join(DIST, "index.html"));
      res.writeHead(200, { "content-type": "text/html" });
      res.end(data);
    } catch { res.writeHead(404); res.end("not built — run npm run build"); }
  }
});

server.listen(PORT, () => console.log(`GatePay demo server on http://localhost:${PORT} (chain ${config.chainId}, ${config.network})`));
