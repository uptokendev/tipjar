// @solana/web3.js expects Node's Buffer. Imported first in main.tsx.
import { Buffer } from "buffer";

const g = globalThis as unknown as { Buffer?: typeof Buffer };
g.Buffer ??= Buffer;
