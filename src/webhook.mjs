import { timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
export async function readSmallBody(request, limit=16384) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return body + decoder.decode();
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new RangeError("Request body exceeds limit");
    }
    body += decoder.decode(value, { stream: true });
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function sameText(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signingKey(value) {
  if (typeof value !== "string" || !/^whsec_[+/A-Za-z0-9]+={0,2}$/.test(value)) return null;
  try {
    const original = value.slice(6);
    const raw = atob(original);
    if (raw.length < 24 || raw.length > 64 || btoa(raw) !== original) return null;
    return Uint8Array.from(raw, (byte) => byte.charCodeAt(0));
  } catch {
    return null;
  }
}

async function signature(secret, id, timestamp, body) {
  const key = await crypto.subtle.importKey("raw", signingKey(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(id + "." + timestamp + "." + body));
  return "v1," + Buffer.from(digest).toString("base64");
}

export function callbackUrl(value, origin) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password ||
        url.hash || url.pathname === "/") return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function sendWebhook(fetcher, url, subscription, ids, message, now) {
  const body = JSON.stringify(message);
  const timestamp = String(Math.floor(now / 1000));
  const signatures = await Promise.all(ids.secrets.map((key) => signature(key, ids.message, timestamp, body)));
  const response = await fetcher(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers: {
      "content-type": "application/json",
      "webhook-id": ids.message,
      "webhook-timestamp": timestamp,
      "webhook-signature": signatures.join(" "),
      "X-MCP-Subscription-Id": subscription,
    },
    body,
  });
  if (message.type !== "verification" || !response.ok) {
    if (response.body) await response.body.cancel();
    return { status: response.status, verified: false };
  }
  const verified = sameText(JSON.parse(await readSmallBody(response))?.challenge, message.challenge);
  return { status: response.status, verified };
}
