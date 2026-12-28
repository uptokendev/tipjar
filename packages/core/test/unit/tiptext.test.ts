import { describe, expect, it } from "vitest";
import { cleanTipText, normalizeTxHash, proofIntent, proofStatement } from "../../src/index.js";

describe("tip name and message", () => {
  it("cleans spaces and hidden characters", () => {
    expect(cleanTipText("  Thanks \n\n for   this ", "message")).toBe("Thanks for this");
    expect(cleanTipText("a\u202Eb\u200Bc", "message")).toBe("a b c"); // bidi override and zero-width space
    expect(cleanTipText("👨‍👩‍👧 family", "message")).toBe("👨‍👩‍👧 family"); // joiner kept
    expect(cleanTipText("", "name")).toBeUndefined();
    expect(cleanTipText("   ", "name")).toBeUndefined();
    expect(cleanTipText(undefined, "name")).toBeUndefined();
  });

  it("refuses links in any common disguise", () => {
    for (const t of ["see https://x", "www.site", "scam.xyz", "t.me/group", "join x.com/me", "go to scam (dot) io", "scam[dot]com", "scam .io", "scam\u3002io", "scam\uff0eio", "ｓｃａｍ.ｉｏ"]) {
      expect(() => cleanTipText(t, "message"), t).toThrow(/Links are not allowed/);
    }
  });

  it("allows normal sentences and numbers", () => {
    for (const t of ["Thanks. Great work", "v1.2 is great", "Paid 3.50 for coffee", "e.g. this", "ok!"]) {
      expect(cleanTipText(t, "message"), t).toBe(t);
    }
  });

  it("caps the length by characters, not bytes", () => {
    expect(cleanTipText("🔥".repeat(140), "message")).toHaveLength(280); // 140 emoji, 2 UTF-16 units each
    expect(() => cleanTipText("🔥".repeat(141), "message")).toThrow(/at most 140/);
    expect(() => cleanTipText("x".repeat(33), "name")).toThrow(/at most 32/);
    expect(() => cleanTipText(42, "name")).toThrow(/must be text/);
  });
});

describe("transaction ids", () => {
  it("EVM hashes are lowercased; Solana signatures kept", () => {
    expect(normalizeTxHash("base", `0x${"AB".repeat(32)}`)).toBe(`0x${"ab".repeat(32)}`);
    expect(() => normalizeTxHash("base", "0x12")).toThrow();
    expect(() => normalizeTxHash("solana", `0x${"ab".repeat(32)}`)).toThrow();
    const sig = "3".repeat(87);
    expect(normalizeTxHash("solana", ` ${sig} `)).toBe(sig);
    expect(() => normalizeTxHash("solana", "0OIl".repeat(22))).toThrow(); // not base58
  });
});

describe("hide and show proofs", () => {
  it("bind to one tip and say what they do", () => {
    expect(proofIntent("hide", { tipId: "12" })).toBe("hide:12");
    expect(proofIntent("show", { tipId: "12" })).toBe("show:12");
    expect(() => proofIntent("hide", {})).toThrow();
    expect(() => proofIntent("hide", { tipId: "1; drop" })).toThrow();
    expect(proofStatement("hide", "jar", { tipId: "7" }, "testnet")).toBe('Prove you own this wallet to hide the message of tip #7 on the tip jar "jar". This is free and sends no transaction.');
    expect(proofStatement("remove", "jar", { tipId: "7" }, "testnet")).toContain("remove tip #7 from the list and the total");
    expect(proofIntent("remove", { tipId: "7" })).toBe("remove:7");
  });
});
