/**
 * Local forks of real mainnets for the Buy & burn fork tests. Mainnet is only READ (anvil
 * --fork-url, solana-test-validator --clone); every transaction goes to the local process,
 * which is stopped by its own PID.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface LocalChain {
  url: string;
  pid: number;
  /** Last lines of the process log, for a failure report. */
  logTail: (lines?: number) => string;
  stop: () => Promise<void>;
}

/** Where ledgers and logs go. Override with TIPJAR_FORK_TMP. */
export const forkTmp = () => process.env.TIPJAR_FORK_TMP || tmpdir();

async function waitFor(check: () => Promise<boolean>, what: string, timeoutMs: number, child: ChildProcess, tail: () => string) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`${what} exited with code ${child.exitCode}\n${tail()}`);
    if (await check().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${what} did not start within ${timeoutMs / 1000}s\n${tail()}`);
}

function stopper(child: ChildProcess, cleanup?: () => void) {
  return async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM"); // this child's own PID only
      await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    cleanup?.();
  };
}

export const rpcCall = async (url: string, method: string, params: unknown[] = []) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await res.json()) as { result?: unknown; error?: unknown };
};

function logFile(prefix: string) {
  const dir = mkdtempSync(join(forkTmp(), prefix));
  const path = join(dir, "process.log");
  const fd = openSync(path, "a");
  const tail = (lines = 40) => {
    try {
      return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n");
    } catch {
      return "";
    }
  };
  return { dir, fd, tail };
}

/** anvil forking `forkUrl` at its latest block, on `port`. */
export async function startAnvilFork(args: { forkUrl: string; port: number; chainId: number }): Promise<LocalChain> {
  const log = logFile("tipjar-anvil-");
  const child = spawn(
    "anvil",
    ["--fork-url", args.forkUrl, "--port", String(args.port), "--retries", "10", "--timeout", "60000", "--no-storage-caching"],
    { stdio: ["ignore", log.fd, log.fd] },
  );
  closeSync(log.fd);
  const url = `http://127.0.0.1:${args.port}`;
  const want = `0x${args.chainId.toString(16)}`;
  await waitFor(async () => (await rpcCall(url, "eth_chainId")).result === want, "anvil fork", 120_000, child, log.tail);
  return { url, pid: child.pid!, logTail: log.tail, stop: stopper(child, () => rmSync(log.dir, { recursive: true, force: true })) };
}

/**
 * solana-test-validator with mainnet accounts cloned in, warped to mainnet's current slot
 * (so cloned lookup tables and programs behave as they do on mainnet).
 */
export async function startCloneValidator(args: {
  port: number;
  url: string;
  clone: string[];
  cloneUpgradeable: string[];
  maybeClone: string[];
}): Promise<LocalChain & { ledger: string }> {
  const log = logFile("tipjar-validator-");
  const ledger = join(log.dir, "ledger");
  const p = args.port;
  const flags = [
    "--ledger", ledger, "--reset",
    // p + 1 is the websocket port (rpc port + 1, which web3.js also assumes).
    "--rpc-port", String(p), "--faucet-port", String(p + 3), "--gossip-port", String(p + 4),
    "--dynamic-port-range", `${p + 5}-${p + 60}`,
    "--url", args.url,
    "--warp-slot",
    ...args.clone.flatMap((a) => ["--clone", a]),
    ...args.cloneUpgradeable.flatMap((a) => ["--clone-upgradeable-program", a]),
    ...args.maybeClone.flatMap((a) => ["--maybe-clone", a]),
  ];
  // `--warp-slot` with no value takes mainnet's current slot; it must not swallow the next flag.
  const i = flags.indexOf("--warp-slot");
  flags.splice(i, 1);
  flags.push("--warp-slot");
  const child = spawn("solana-test-validator", flags, { stdio: ["ignore", log.fd, log.fd] });
  closeSync(log.fd);
  const url = `http://127.0.0.1:${p}`;
  await waitFor(async () => (await rpcCall(url, "getHealth")).result === "ok", "solana-test-validator", 240_000, child, log.tail);
  return { url, ledger, pid: child.pid!, logTail: log.tail, stop: stopper(child, () => rmSync(log.dir, { recursive: true, force: true })) };
}
