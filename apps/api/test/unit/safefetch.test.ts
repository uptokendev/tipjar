import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FetchFailure, isPublicAddress, safeFetch, type SafeFetchOptions } from "../../src/safefetch.js";

// A local https server for example.test, with a self-signed certificate.
let server: https.Server;
let opts: SafeFetchOptions;
const routes = new Map<string, (res: import("node:http").ServerResponse) => void>();

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "tipjar-tls-"));
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=example.test",
    "-addext", "subjectAltName=DNS:example.test,DNS:www.example.test",
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"),
  ], { stdio: "ignore" });
  const key = readFileSync(join(dir, "key.pem"));
  const cert = readFileSync(join(dir, "cert.pem"));
  rmSync(dir, { recursive: true, force: true });
  server = https.createServer({ key, cert }, (req, res) => {
    const route = routes.get(req.url ?? "");
    if (route) return route(res);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  opts = {
    port: (server.address() as AddressInfo).port,
    ca: cert,
    // example.test and www.example.test live on this machine; the address rule is relaxed for it.
    resolve: (_h, _o, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }]),
    isAllowed: (a) => a === "127.0.0.1",
  };
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const failure = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (err) => err);
  expect(e).toBeInstanceOf(FetchFailure);
  return e as FetchFailure;
};

describe("reading a verification file", () => {
  it("reads a small file, and gives other statuses back as they are", async () => {
    routes.set("/.well-known/tipjar.json", (res) => res.writeHead(200, { "content-type": "application/json" }).end('{"jars":[]}'));
    expect(await safeFetch("https://example.test/.well-known/tipjar.json", opts)).toMatchObject({ status: 200, body: '{"jars":[]}' });
    expect((await safeFetch("https://example.test/missing", opts)).status).toBe(404);
  });

  it("follows a redirect on the same terms", async () => {
    routes.set("/a", (res) => res.writeHead(301, { location: "https://www.example.test/b" }).end());
    routes.set("/b", (res) => res.writeHead(302, { location: "/c" }).end());
    routes.set("/c", (res) => res.writeHead(200).end("ok"));
    expect(await safeFetch("https://example.test/a", opts)).toMatchObject({ status: 200, body: "ok", url: "https://www.example.test/c" });
  });

  it("refuses redirects to http, to another port, to a private IP, or more than 3", async () => {
    routes.set("/to-http", (res) => res.writeHead(301, { location: "http://example.test/c" }).end());
    routes.set("/to-port", (res) => res.writeHead(301, { location: "https://example.test:8443/c" }).end());
    routes.set("/to-ip", (res) => res.writeHead(301, { location: "https://169.254.169.254/latest/meta-data" }).end());
    routes.set("/loop", (res) => res.writeHead(302, { location: "/loop" }).end());
    expect((await failure(safeFetch("https://example.test/to-http", opts))).message).toMatch(/over https/);
    expect((await failure(safeFetch("https://example.test/to-port", opts))).message).toMatch(/default https port/);
    expect((await failure(safeFetch("https://example.test/to-ip", opts))).message).toMatch(/another site \(169.254.169.254\)/); // and the IP rule below
    expect((await failure(safeFetch("https://example.test/loop", opts))).message).toMatch(/too many times/);
  });

  it("refuses a redirect to another site: the badge names the site the file is on", async () => {
    routes.set("/away", (res) => res.writeHead(302, { location: "https://other.test/.well-known/tipjar.json" }).end());
    const e = await failure(safeFetch("https://example.test/away", opts));
    expect(e).toMatchObject({ definite: true, message: "The file redirects to another site (other.test). Put it on example.test itself." });
  });

  it("a caller can narrow where redirects may go", async () => {
    routes.set("/to-www", (res) => res.writeHead(302, { location: "https://www.example.test/www-ok" }).end());
    routes.set("/www-ok", (res) => res.writeHead(200).end("ok"));
    expect((await safeFetch("https://example.test/to-www", opts)).body).toBe("ok");
    const seen: string[] = [];
    const e = await failure(safeFetch("https://example.test/to-www", { ...opts, redirectAllowed: (site, host) => (seen.push(`${site}>${host}`), false) }));
    expect(e.message).toMatch(/another site \(www.example.test\)/);
    expect(seen).toEqual(["example.test>www.example.test"]);
  });

  it("closes the connection on an error page instead of reading it to the end", async () => {
    let closed = false;
    routes.set("/drip", (res) => {
      res.writeHead(404);
      const t = setInterval(() => res.write("x".repeat(1024)), 20);
      res.on("close", () => {
        closed = true;
        clearInterval(t);
      });
    });
    expect((await safeFetch("https://example.test/drip", opts)).status).toBe(404);
    await new Promise((r) => setTimeout(r, 200));
    expect(closed).toBe(true);
  });

  it("refuses a name that points to a private address (the real rule)", async () => {
    const e = await failure(safeFetch("https://example.test/.well-known/tipjar.json", { ...opts, isAllowed: undefined }));
    expect(e).toMatchObject({ definite: true, message: "The site's name points to a private address" });
  });

  it("refuses a name if any one of its addresses is private", async () => {
    const both = { ...opts, isAllowed: undefined, resolve: ((_h: string, _o: unknown, cb: any) => cb(null, [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }])) as any };
    expect((await failure(safeFetch("https://example.test/x", both))).message).toBe("The site's name points to a private address");
  });

  it("refuses IP addresses in the link, where no name lookup happens", async () => {
    for (const u of ["https://127.0.0.1/x", "https://[::1]/x", "https://10.1.2.3/x"]) {
      expect((await failure(safeFetch(u, { ...opts, isAllowed: undefined }))).message, u).toMatch(/is not a public address/);
    }
  });

  it("stops reading past the size cap, with or without a length header", async () => {
    const big = "x".repeat(20 * 1024);
    routes.set("/big", (res) => res.writeHead(200, { "content-length": String(big.length) }).end(big));
    routes.set("/big-chunked", (res) => {
      res.writeHead(200);
      res.write(big.slice(0, 10_000));
      res.end(big.slice(10_000));
    });
    expect((await failure(safeFetch("https://example.test/big", opts))).message).toMatch(/bigger than 16 KB/);
    expect((await failure(safeFetch("https://example.test/big-chunked", opts))).definite).toBe(true);
  });

  it("gives up after the deadline, as a failure that may pass later", async () => {
    routes.set("/slow", () => {}); // never answers
    const e = await failure(safeFetch("https://example.test/slow", { ...opts, timeoutMs: 300 }));
    expect(e).toMatchObject({ definite: false, message: "The site took too long to answer" });
  });

  it("an unknown name is a definite failure, a refused connection is not", async () => {
    const nx = { ...opts, resolve: ((_h: string, _o: unknown, cb: any) => cb(Object.assign(new Error("nx"), { code: "ENOTFOUND" }), [])) as any };
    expect(await failure(safeFetch("https://nope.example.test/x", nx))).toMatchObject({ definite: true });
    const closed = { ...opts, port: 1 };
    expect(await failure(safeFetch("https://example.test/x", closed))).toMatchObject({ definite: false });
  });
});

describe("which addresses count as public", () => {
  it("refuses private, local, metadata and special ranges", () => {
    for (const a of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.4", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "64:ff9b::a00:1", "2002:a00:1::1", "not-an-ip"]) {
      expect(isPublicAddress(a), a).toBe(false);
    }
  });
  it("allows public ones", () => {
    for (const a of ["8.8.8.8", "93.184.216.34", "185.199.108.133", "2606:4700:4700::1111", "2a01:4f8::1"]) {
      expect(isPublicAddress(a), a).toBe(true);
    }
  });
});
