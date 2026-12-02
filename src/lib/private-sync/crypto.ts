/** Browser-only end-to-end encryption. Pairing secrets never enter relay requests. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Side = "a" | "b";
export type Pairing = { secret: string; accountHash: string; side: Side };
export type SealedMessage = { id: string; nonce: string; ciphertext: string };
const text = new TextEncoder();
export function base64(bytes: Uint8Array) { let binary=""; for(let at=0;at<bytes.length;at+=32768)binary+=String.fromCharCode(...bytes.subarray(at,at+32768)); return btoa(binary).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,""); }
export function unbase64(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw Error("Invalid private-sync data.");
  return Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")), char => char.charCodeAt(0));
}
export async function accountHash(account: string) { return base64(new Uint8Array(await crypto.subtle.digest("SHA-256",text.encode(`deeplog-private-account-v1:${account}`)))); }
export async function createPairing(account: string): Promise<Pairing> { return {secret:base64(crypto.getRandomValues(new Uint8Array(32))),accountHash:await accountHash(account),side:"a"}; }
export function pairingCode(pair: Pairing) { return `dlp1.${pair.secret}.${pair.accountHash}.${pair.side === "a" ? "b" : "a"}`; }
export function parsePairing(value: string): Pairing {
  let code=value.trim();
  if (/^https?:\/\//.test(code)) code=new URLSearchParams(new URL(code).hash.slice(1)).get("private-sync") ?? "";
  const match=code.match(/^dlp1\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.([ab])$/);
  if (!match || unbase64(match[1]).length!==32 || unbase64(match[2]).length!==32) throw Error("Enter a valid pairing code or pairing link.");
  return {secret:match[1],accountHash:match[2],side:match[3] as Side};
}
async function material(pair: Pairing, purpose: string) {
  const root=await crypto.subtle.importKey("raw",unbase64(pair.secret),"HKDF",false,["deriveBits"]);
  return crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt:text.encode("deeplog-private-recent-sync-v1"),info:text.encode(purpose)},root,256);
}
export async function capability(pair: Pairing) { return base64(new Uint8Array(await material(pair,"relay-access"))); }
async function encryptionKey(pair: Pairing) { return crypto.subtle.importKey("raw",await material(pair,"message-encryption"),"AES-GCM",false,["encrypt","decrypt"]); }
function aad(side: Side, id: string) { return text.encode(`deeplog-private-recent-sync-v1:${side}:${id}`); }
export async function seal(pair: Pairing, value: unknown): Promise<SealedMessage> {
  const plain=text.encode(JSON.stringify(value));
  if (plain.length>1_200_000) throw Error("Private history is too large to send. Your local timers are safe.");
  const id=crypto.randomUUID(),nonce=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:aad(pair.side,id)},await encryptionKey(pair),plain);
  return {id,nonce:base64(nonce),ciphertext:base64(new Uint8Array(encrypted))};
}
export async function openMessage(pair: Pairing, message: SealedMessage): Promise<unknown> {
  if (!UUID.test(message.id) || !/^[A-Za-z0-9_-]{16}$/.test(message.nonce) || message.ciphertext.length>1_600_024) throw Error("Invalid encrypted message.");
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:unbase64(message.nonce),additionalData:aad(pair.side === "a" ? "b" : "a",message.id)},await encryptionKey(pair),unbase64(message.ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}
