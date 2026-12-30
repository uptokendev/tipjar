/**
 * A wallet that never answers a connect request (its approval window did not open, or was
 * lost behind the browser) must not leave the buttons disabled for good. Pure, so it is
 * tested without a wallet.
 */

export const CONNECT_TIMEOUT_MS = 30_000;
/** WalletConnect waits for a QR code to be scanned on a phone: that takes longer than an approval. */
export const QR_TIMEOUT_MS = 180_000;

export class ConnectTimeout extends Error {}

export const SIGN_TIMEOUT_MS = 60_000;
export const NO_SIGNATURE = "Your wallet did not answer. Open the wallet and check for a waiting request, or try again.";

/** A disconnect the wallet does not answer is dropped by the page after this long. */
export const DISCONNECT_TIMEOUT_MS = 5_000;

/** A message signature, or an error the page can show when the wallet stays silent. */
export async function signWithin<T>(signature: Promise<T>): Promise<T> {
  try {
    return await withTimeout(signature, SIGN_TIMEOUT_MS);
  } catch (e) {
    throw e instanceof ConnectTimeout ? new Error(NO_SIGNATURE) : e;
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ConnectTimeout("The wallet did not answer")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export const noAnswerSolana = (wallet: string) => `${wallet} did not answer. Check the ${wallet} window, or switch the account in ${wallet} and try again.`;

/** `wallet` is unknown for a wallet that does not announce its name ("Browser wallet"). */
export const noAnswerEvm = (wallet?: string) =>
  wallet ? `${wallet} did not answer. Check the ${wallet} window and try again.` : "Your wallet did not answer. Check the wallet window and try again.";
