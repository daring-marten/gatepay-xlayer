// Extract ABIs from Foundry artifacts into src/lib/abis.json so the
// frontend can never drift from the contracts.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "..", "contracts", "out");
const artifact = (f) => JSON.parse(readFileSync(join(OUT, f), "utf8"));

const abis = {
  processor: artifact("TapeProcessor.sol/TapeProcessor.json").abi,
  token: artifact("MockUSD.sol/MockUSD.json").abi,
  escrow: artifact("GatePayEscrow.sol/GatePayEscrow.json").abi,
};

mkdirSync(join(here, "..", "src", "lib"), { recursive: true });
writeFileSync(join(here, "..", "src", "lib", "abis.json"), JSON.stringify(abis, null, 2));
console.log("abis.json written");
