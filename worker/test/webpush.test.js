// Checks our Web Push code against independent code:
// http_ece (the RFC 8188 reference library used by the web-push package) and node:crypto.
import { test } from "node:test";
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import ece from "http_ece";
import { encryptPayload, vapidAuth, b64urlEncode, b64urlDecode } from "../src/webpush.js";

// A fake browser subscription: a P-256 key pair and a 16-byte auth secret.
function fakeBrowser() {
  const ecdh = nodeCrypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = nodeCrypto.randomBytes(16);
  return { ecdh, keys: { p256dh: b64urlEncode(ecdh.getPublicKey()), auth: b64urlEncode(auth) } };
}

test("base64url round trip", () => {
  const bytes = nodeCrypto.randomBytes(65);
  assert.deepEqual(Buffer.from(b64urlDecode(b64urlEncode(bytes))), bytes);
  assert.ok(!/[+/=]/.test(b64urlEncode(bytes)));
});

test("the browser side can decrypt our message (aes128gcm)", async () => {
  const b = fakeBrowser();
  const text = JSON.stringify({ title: "Work done", body: "Time for a 5 min break." });
  const body = await encryptPayload(new TextEncoder().encode(text), b.keys.p256dh, b.keys.auth);
  // Header: 16 salt + 4 record size + 1 + 65 key id.
  assert.equal(new DataView(body.buffer).getUint32(16), 4096);
  assert.equal(body[20], 65);
  const plain = ece.decrypt(Buffer.from(body), { version: "aes128gcm", privateKey: b.ecdh, authSecret: b.keys.auth });
  assert.equal(plain.toString(), text);
});

test("each message uses a new salt and sender key", async () => {
  const b = fakeBrowser();
  const data = new TextEncoder().encode("x");
  const one = await encryptPayload(data, b.keys.p256dh, b.keys.auth);
  const two = await encryptPayload(data, b.keys.p256dh, b.keys.auth);
  assert.notDeepEqual(one.slice(0, 16), two.slice(0, 16));
  assert.notDeepEqual(one.slice(21, 86), two.slice(21, 86));
});

test("bad subscription keys are refused", async () => {
  const data = new TextEncoder().encode("x");
  await assert.rejects(encryptPayload(data, b64urlEncode(new Uint8Array(10)), b64urlEncode(new Uint8Array(16))));
  const b = fakeBrowser();
  await assert.rejects(encryptPayload(data, b.keys.p256dh, b64urlEncode(new Uint8Array(5))));
});

test("VAPID header: a valid ES256 token for the push service origin", async () => {
  const ecdh = nodeCrypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const pub = b64urlEncode(ecdh.getPublicKey());
  const priv = b64urlEncode(ecdh.getPrivateKey());
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const header = await vapidAuth("https://web.push.apple.com/abc123", "https://example.org/", pub, priv, now);
  const m = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(m, header);
  assert.equal(m[2], pub);
  const [h, c, s] = m[1].split(".");
  assert.deepEqual(JSON.parse(Buffer.from(b64urlDecode(h)).toString()), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(b64urlDecode(c)).toString());
  assert.equal(claims.aud, "https://web.push.apple.com");
  assert.equal(claims.sub, "https://example.org/");
  assert.equal(claims.exp, now / 1000 + 12 * 3600);
  // Check the signature with node:crypto.
  const key = nodeCrypto.createPublicKey({ key: { kty: "EC", crv: "P-256",
    x: b64urlEncode(ecdh.getPublicKey().subarray(1, 33)), y: b64urlEncode(ecdh.getPublicKey().subarray(33)) }, format: "jwk" });
  const ok = nodeCrypto.verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(b64urlDecode(s)));
  assert.ok(ok);
});
