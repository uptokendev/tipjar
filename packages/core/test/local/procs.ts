/** Starts a local chain process and stops exactly that process (by its own PID). */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface LocalChain {
  url: string;
  stop: () => Promise<void>;
}

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs: number, child: ChildProcess) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`${what} exited with code ${child.exitCode}`);
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not start within ${timeoutMs / 1000}s`);
}

function stopper(child: ChildProcess, cleanup?: () => void) {
  return async () => {
    if (child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    cleanup?.();
  };
}

const rpc = async (url: string, method: string) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
  });
  return (await res.json()) as { result?: unknown };
};

export async function startSolanaValidator(port = 18899): Promise<LocalChain> {
  const ledger = mkdtempSync(join(tmpdir(), "tipjar-ledger-"));
  const child = spawn(
    "solana-test-validator",
    ["--ledger", ledger, "--reset", "--quiet", "--rpc-port", String(port), "--faucet-port", String(port + 1001), "--dynamic-port-range", `${port + 2000}-${port + 2100}`],
    { stdio: "ignore" },
  );
  const url = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await rpc(url, "getHealth")).result === "ok", "solana-test-validator", 90_000, child);
  return { url, stop: stopper(child, () => rmSync(ledger, { recursive: true, force: true })) };
}

export async function startAnvil(port = 18545): Promise<LocalChain> {
  const child = spawn("anvil", ["--port", String(port), "--silent"], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  await waitFor(async () => (await rpc(url, "eth_chainId")).result === "0x7a69", "anvil", 30_000, child);
  return { url, stop: stopper(child) };
}
