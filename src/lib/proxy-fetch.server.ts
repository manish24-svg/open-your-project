// Sends an HTTPS request through an authenticated HTTP CONNECT or SOCKS5 proxy (e.g. Webshare).
// Uses Worker TCP sockets in production, Node net/tls in local dev.
interface ProxyRes { status: number; text: string }

function parseResponse(raw: Uint8Array): ProxyRes {
  const dec = new TextDecoder();
  let idx = -1;
  for (let i = 0; i < raw.length - 3; i++) if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) { idx = i; break; }
  if (idx < 0) throw new Error("Bad response from proxy");
  const head = dec.decode(raw.slice(0, idx));
  let body = raw.slice(idx + 4);
  const status = Number(head.split(" ")[1]);
  if (/transfer-encoding:\s*chunked/i.test(head)) {
    const parts: Uint8Array[] = []; let p = 0;
    while (p < body.length) {
      let e = p; while (e < body.length - 1 && !(body[e] === 13 && body[e + 1] === 10)) e++;
      const len = parseInt(dec.decode(body.slice(p, e)), 16);
      if (!len) break;
      parts.push(body.slice(e + 2, e + 2 + len)); p = e + 2 + len + 2;
    }
    const total = parts.reduce((n, x) => n + x.length, 0); const out = new Uint8Array(total); let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    body = out;
  }
  return { status, text: dec.decode(body) };
}

// SOCKS5 handshake (RFC 1928 + 1929 user/pass) over an already-open byte stream.
async function socks5Handshake(write: (b: Uint8Array) => Promise<void>, read: (n: number) => Promise<Uint8Array>, proxy: URL, host: string, port: number) {
  const enc = new TextEncoder();
  const user = enc.encode(decodeURIComponent(proxy.username)), pass = enc.encode(decodeURIComponent(proxy.password));
  await write(new Uint8Array(user.length ? [5, 1, 2] : [5, 1, 0]));
  const m = await read(2);
  if (m[0] !== 5 || m[1] === 0xff) throw new Error("SOCKS5 proxy rejected auth methods");
  if (m[1] === 2) {
    await write(new Uint8Array([1, user.length, ...user, pass.length, ...pass]));
    const a = await read(2);
    if (a[1] !== 0) throw new Error("SOCKS5 proxy rejected username/password");
  }
  const h = enc.encode(host);
  await write(new Uint8Array([5, 1, 0, 3, h.length, ...h, (port >> 8) & 255, port & 255]));
  const r = await read(4);
  if (r[1] !== 0) throw new Error(`SOCKS5 connect failed (code ${r[1]})`);
  const alen = r[3] === 1 ? 4 : r[3] === 4 ? 16 : (await read(1))[0]!;
  await read(alen + 2);
}

function byteReader(next: () => Promise<Uint8Array | null>) {
  let buf = new Uint8Array(0);
  return async (n: number) => {
    while (buf.length < n) {
      const c = await next();
      if (!c) throw new Error("Proxy closed the connection");
      const nb = new Uint8Array(buf.length + c.length); nb.set(buf); nb.set(c, buf.length); buf = nb;
    }
    const out = buf.slice(0, n); buf = buf.slice(n); return out;
  };
}

export async function proxyFetch(proxyUrl: string, target: string, init: { method: string; headers: Record<string, string>; body: string | null }): Promise<ProxyRes> {
  const proxy = new URL(proxyUrl), url = new URL(target);
  const host = url.hostname, port = Number(url.port || 443);
  const auth = proxy.username ? `Proxy-Authorization: Basic ${btoa(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`)}\r\n` : "";
  const connectReq = `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`;
  const body = init.body ?? "";
  const hdrs = { ...init.headers, Host: host, Connection: "close", "Content-Length": String(new TextEncoder().encode(body).length) };
  const req = `${init.method} ${url.pathname}${url.search} HTTP/1.1\r\n${Object.entries(hdrs).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${body}`;
  const enc = new TextEncoder();
  const pPort = Number(proxy.port || 80);

  let sockets: any = null;
  try { sockets = await import(/* @vite-ignore */ "cloudflare:" + "sockets"); } catch { /* local dev */ }

  const isSocks = proxy.protocol.startsWith("socks");

  if (isSocks && sockets?.connect) {
    const sock = sockets.connect({ hostname: proxy.hostname, port: pPort }, { secureTransport: "starttls" });
    const w = sock.writable.getWriter(); const r = sock.readable.getReader();
    const read = byteReader(async () => { const { value, done } = await r.read(); return done ? null : value; });
    await socks5Handshake((b) => w.write(b), read, proxy, host, port);
    w.releaseLock(); r.releaseLock();
    const tls = sock.startTls({ expectedServerHostname: host });
    const tw = tls.writable.getWriter(); await tw.write(enc.encode(req)); tw.releaseLock();
    const chunks: Uint8Array[] = []; const tr = tls.readable.getReader();
    for (;;) { const { value, done } = await tr.read(); if (done) break; chunks.push(value); }
    return parseResponse(concat(chunks));
  }

  if (isSocks) {
    const net = await import("node:net"), tlsMod = await import("node:tls");
    const s = net.connect(pPort, proxy.hostname);
    await new Promise<void>((res, rej) => { s.once("connect", () => res()); s.once("error", rej); });
    const queue: Uint8Array[] = []; let waiter: ((c: Uint8Array | null) => void) | null = null;
    const onData = (d: Buffer) => { const c = new Uint8Array(d); if (waiter) { const w = waiter; waiter = null; w(c); } else queue.push(c); };
    s.on("data", onData);
    const read = byteReader(() => queue.length ? Promise.resolve(queue.shift()!) : new Promise((res) => { waiter = res; }));
    await socks5Handshake((b) => new Promise((res) => s.write(b, () => res())), read, proxy, host, port);
    s.off("data", onData);
    return new Promise<ProxyRes>((resolve, reject) => {
      const t = tlsMod.connect({ socket: s, servername: host }, () => t.write(req));
      const chunks: Uint8Array[] = [];
      t.on("data", (c: Buffer) => chunks.push(new Uint8Array(c)));
      t.on("end", () => { try { resolve(parseResponse(concat(chunks))); } catch (e) { reject(e); } });
      t.on("error", reject);
    });
  }

  if (sockets?.connect) {
    const sock = sockets.connect({ hostname: proxy.hostname, port: pPort }, { secureTransport: "starttls" });
    const w = sock.writable.getWriter(); await w.write(enc.encode(connectReq)); w.releaseLock();
    const r = sock.readable.getReader(); let acc = "";
    while (!acc.includes("\r\n\r\n")) { const { value, done } = await r.read(); if (done) break; acc += new TextDecoder().decode(value); }
    r.releaseLock();
    if (!/^HTTP\/1\.[01] 200/.test(acc)) throw new Error(`Proxy refused connection: ${acc.split("\r\n")[0]}`);
    const tls = sock.startTls({ expectedServerHostname: host });
    const tw = tls.writable.getWriter(); await tw.write(enc.encode(req)); tw.releaseLock();
    const chunks: Uint8Array[] = []; const tr = tls.readable.getReader();
    for (;;) { const { value, done } = await tr.read(); if (done) break; chunks.push(value); }
    return parseResponse(concat(chunks));
  }

  const net = await import("node:net"), tlsMod = await import("node:tls");
  return new Promise<ProxyRes>((resolve, reject) => {
    const s = net.connect(pPort, proxy.hostname, () => s.write(connectReq));
    s.once("error", reject);
    let acc = "";
    const onData = (d: Buffer) => {
      acc += d.toString("latin1");
      if (!acc.includes("\r\n\r\n")) return;
      s.off("data", onData);
      if (!/^HTTP\/1\.[01] 200/.test(acc)) { s.destroy(); return reject(new Error(`Proxy refused connection: ${acc.split("\r\n")[0]}`)); }
      const t = tlsMod.connect({ socket: s, servername: host }, () => t.write(req));
      const chunks: Uint8Array[] = [];
      t.on("data", (c: Buffer) => chunks.push(new Uint8Array(c)));
      t.on("end", () => { try { resolve(parseResponse(concat(chunks))); } catch (e) { reject(e); } });
      t.on("error", reject);
    };
    s.on("data", onData);
  });
}

function concat(chunks: Uint8Array[]) {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
