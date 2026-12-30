import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { intervalWhileVisible } from "../src/visible";
import { CONNECT_TIMEOUT_MS, ConnectTimeout, NO_SIGNATURE, noAnswerEvm, noAnswerSolana, SIGN_TIMEOUT_MS, signWithin, withTimeout } from "../src/wallet/timeout";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("withTimeout", () => {
  it("gives up on a connect that never settles, after 30 seconds and not before", async () => {
    const settled = vi.fn();
    const p = withTimeout(new Promise<void>(() => {}), CONNECT_TIMEOUT_MS);
    p.then(settled, settled);
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(expect.any(ConnectTimeout));
  });

  it("passes an answer and a refusal through and leaves no timer behind", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
    const refused = new Error("User rejected the request");
    await expect(withTimeout(Promise.reject(refused), 1000)).rejects.toBe(refused);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores an answer that comes after giving up", async () => {
    let answer!: (v: string) => void;
    const p = withTimeout(new Promise<string>((r) => (answer = r)), 1000);
    const caught = expect(p).rejects.toBeInstanceOf(ConnectTimeout);
    await vi.advanceTimersByTimeAsync(1000);
    answer("late");
    await caught;
  });

  it("names the wallet in the message", () => {
    expect(noAnswerSolana("Phantom")).toBe("Phantom did not answer. Check the Phantom window, or switch the account in Phantom and try again.");
    expect(noAnswerEvm("MetaMask")).toBe("MetaMask did not answer. Check the MetaMask window and try again.");
    expect(noAnswerEvm()).toBe("Your wallet did not answer. Check the wallet window and try again.");
  });
});

describe("signWithin", () => {
  it("stops waiting for a signature after 60 seconds with a message the page can show", async () => {
    const settled = vi.fn();
    signWithin(new Promise<string>(() => {})).then(settled, (e: Error) => settled(e.message));
    await vi.advanceTimersByTimeAsync(SIGN_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(NO_SIGNATURE);
  });

  it("passes a signature and a refusal through unchanged", async () => {
    await expect(signWithin(Promise.resolve("sig"))).resolves.toBe("sig");
    const refused = new Error("User rejected the request");
    await expect(signWithin(Promise.reject(refused))).rejects.toBe(refused);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("intervalWhileVisible", () => {
  it("does nothing while the tab is hidden, resumes when visible and stops", async () => {
    let hidden = false;
    const tick = vi.fn();
    const stop = intervalWhileVisible(tick, 4000, () => hidden);
    await vi.advanceTimersByTimeAsync(8000);
    expect(tick).toHaveBeenCalledTimes(2);
    hidden = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(2);
    hidden = false;
    await vi.advanceTimersByTimeAsync(4000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
