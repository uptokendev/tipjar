import { afterEach, describe, expect, it, vi } from "vitest";
import { anyRemembered, forget, recall, remember } from "../src/wallet/remember";

const fakeStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
afterEach(() => vi.unstubAllGlobals());

describe("remembered wallets", () => {
  it("starts empty, keeps a name per kind, and forgets it", () => {
    vi.stubGlobal("window", { localStorage: fakeStorage() });
    expect(anyRemembered()).toBe(false);
    remember("solana", "Phantom");
    expect([recall("solana"), recall("evm"), anyRemembered()]).toEqual(["Phantom", null, true]);
    forget("solana");
    expect(anyRemembered()).toBe(false);
  });

  it("works with storage switched off", () => {
    vi.stubGlobal("window", {
      get localStorage(): never {
        throw new Error("denied");
      },
    });
    remember("evm", "injected");
    forget("evm");
    expect(anyRemembered()).toBe(false);
  });
});
