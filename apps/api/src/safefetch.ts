/**
 * Reads a small public file over https for verification. The URL comes from a jar's
 * website link, so anyone can pick it: this must never reach our own network.
 *
 * - https on the default port only, no credentials in the URL;
 * - every address a host resolves to must be public, checked in the socket's own DNS
 *   lookup, so a name cannot pass the check and then connect somewhere else (rebinding);
 *   a host that is an IP literal (no lookup happens) is checked directly;
 * - at most 3 redirects, each checked the same way, and only within the same site (the
 *   host itself or its www. twin): a badge for example.org must come from example.org;
 * - one deadline for the whole read, a size cap, no compression, no keep-alive.
 */

import dns, { type LookupAddress } from "node:dns";
import https from "node:https";
import net, { BlockList } from "node:net";

// One list per family: a BlockList also tests IPv4 addresses against IPv6 ranges (as
// ::ffff:a.b.c.d), so with ::ffff:0:0/96 in the same list every IPv4 address would match.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const) {
  blocked4.addSubnet(a, p, "ipv4");
}
for (const [a, p] of [
  ["::", 96], // unspecified, loopback, IPv4-compatible
  ["::ffff:0:0", 96], // IPv4-mapped
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32], // Teredo
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10],
  ["ff00::", 8], // multicast
] as const) {
  blocked6.addSubnet(a, p, "ipv6");
}

export function isPublicAddress(address: string, family?: number | string): boolean {
  const fam = family === 6 || family === "IPv6" || (family === undefined && net.isIPv6(address)) ? "ipv6" : "ipv4";
  if (fam === "ipv4" ? !net.isIPv4(address) : !net.isIPv6(address)) return false;
  return fam === "ipv4" ? !blocked4.check(address, "ipv4") : !blocked6.check(address, "ipv6");
}

/** A read that failed. `definite`: the site answered (or does not exist); else it may work later. */
export class FetchFailure extends Error {
  constructor(
    message: string,
    public definite: boolean,
  ) {
    super(message);
  }
}

export interface FetchedFile {
  status: number;
  body: string;
  url: string;
  /** Only with `binary`: the raw file and its declared type. */
  bytes?: Buffer;
  contentType?: string;
}

type LookupFn = (hostname: string, options: dns.LookupAllOptions, cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: string;
  /** Also return the raw bytes and content type (for pictures). */
  binary?: boolean;
  /**
   * May a redirect go from the first host (`site`, without www.) to `host`? Default: only the
   * site itself or its www. twin. Every hop is still https and checked for public addresses.
   */
  redirectAllowed?: (site: string, host: string) => boolean;
  /** Tests only: resolver, address rule, port and CA for a local https server. */
  resolve?: LookupFn;
  isAllowed?: (address: string, family: number) => boolean;
  port?: number;
  ca?: string | Buffer;
}

const REFUSED = "ETIPJAR_NOT_PUBLIC";

function checkUrl(raw: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw new FetchFailure("The site redirected to an invalid link", true);
  }
  if (url.protocol !== "https:") throw new FetchFailure("The file must be served over https", true);
  if (url.port !== "" || url.username || url.password) throw new FetchFailure("The file must be on the default https port, without a login in the link", true);
  return url;
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<FetchedFile> {
  const maxBytes = opts.maxBytes ?? 16 * 1024;
  const maxRedirects = opts.maxRedirects ?? 3;
  const isAllowed = opts.isAllowed ?? isPublicAddress;
  const resolve: LookupFn = opts.resolve ?? ((h, o, cb) => dns.lookup(h, o, cb));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), opts.timeoutMs ?? 5_000);

  // Resolves through `resolve` and refuses the connection if any address is not public.
  const guardedLookup = (hostname: string, options: dns.LookupOptions, cb: (...args: any[]) => void) => {
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return cb(err);
      if (!addresses.length) return cb(Object.assign(new Error("no address"), { code: "ENOTFOUND" }));
      if (addresses.some((a) => !isAllowed(a.address, a.family))) return cb(Object.assign(new Error(`${hostname} is not public`), { code: REFUSED }));
      if (options.all) cb(null, addresses);
      else cb(null, addresses[0]!.address, addresses[0]!.family);
    });
  };

  const once = (url: URL) =>
    new Promise<{ status: number; location?: string; body: string; bytes?: Buffer; contentType?: string }>((resolveP, reject) => {
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (net.isIP(host) && !isAllowed(host, net.isIP(host))) return reject(new FetchFailure(`${host} is not a public address`, true));
      const req = https.request(
        {
          host,
          port: opts.port ?? 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          agent: false,
          lookup: guardedLookup as never,
          servername: net.isIP(host) ? undefined : host,
          ca: opts.ca,
          signal: abort.signal,
          headers: {
            host: url.host,
            accept: opts.accept ?? "application/json, text/plain;q=0.9, */*;q=0.1",
            "accept-encoding": "identity",
            "user-agent": "tipjar-verifier/1 (+https://github.com/uptokendev/tipjar)",
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // Close at once on anything but a file to read: draining a body would outlive the deadline.
          if (status >= 300 && status < 400 && res.headers.location) {
            res.destroy();
            return resolveP({ status, location: res.headers.location, body: "" });
          }
          if (status < 200 || status >= 300) {
            res.destroy();
            return resolveP({ status, body: "" });
          }
          const declared = Number(res.headers["content-length"] ?? 0);
          if (declared > maxBytes) {
            res.destroy();
            return reject(new FetchFailure(`The file is bigger than ${Math.round(maxBytes / 1024)} KB`, true));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) {
              res.destroy();
              reject(new FetchFailure(`The file is bigger than ${Math.round(maxBytes / 1024)} KB`, true));
            } else chunks.push(c);
          });
          res.on("end", () => {
            const bytes = Buffer.concat(chunks);
            resolveP({ status, body: bytes.toString("utf8"), ...(opts.binary ? { bytes, contentType: res.headers["content-type"] } : {}) });
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end();
    });

  try {
    let url = checkUrl(rawUrl);
    const site = url.hostname.replace(/^www\./, "");
    for (let hop = 0; ; hop++) {
      const r = await once(url);
      if (r.location === undefined) {
        return { status: r.status, body: r.body, url: url.toString(), ...(r.bytes ? { bytes: r.bytes, contentType: r.contentType } : {}) };
      }
      if (hop >= maxRedirects) throw new FetchFailure("The site redirected too many times", true);
      url = checkUrl(r.location, url.toString());
      const allowed = opts.redirectAllowed ?? ((from: string, to: string) => to.replace(/^www\./, "") === from);
      if (!allowed(site, url.hostname.toLowerCase())) {
        throw new FetchFailure(`The file redirects to another site (${url.hostname}). Put it on ${site} itself.`, true);
      }
    }
  } catch (e) {
    if (e instanceof FetchFailure) throw e;
    const code = (e as NodeJS.ErrnoException)?.code;
    if (abort.signal.aborted) throw new FetchFailure("The site took too long to answer", false);
    if (code === REFUSED) throw new FetchFailure("The site's name points to a private address", true);
    if (code === "ENOTFOUND") throw new FetchFailure("The site's name does not exist", true);
    throw new FetchFailure(`Could not reach the site (${code ?? "network error"})`, false);
  } finally {
    clearTimeout(timer);
  }
}
