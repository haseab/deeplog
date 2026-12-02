import {webcrypto} from "node:crypto";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {accountHash,capability,createPairing,openMessage,pairingCode,parsePairing,seal} from "./crypto";
beforeEach(()=>vi.stubGlobal("crypto",webcrypto));afterEach(()=>vi.unstubAllGlobals());
it("pairs out of band and derives a relay capability separate from the encryption secret",async()=>{
 const a=await createPairing("11:22"),b=parsePairing(pairingCode(a));
 expect(b.side).toBe("b");expect(b.accountHash).toBe(await accountHash("11:22"));
 expect(await capability(a)).toBe(await capability(b));expect(await capability(a)).not.toBe(a.secret);
 const packet=await seal(a,{description:"Example private activity",usageCount:7});
 expect(JSON.stringify(packet)).not.toContain("Example private activity");expect(JSON.stringify(packet)).not.toContain(a.secret);
 expect(await openMessage(b,packet)).toEqual({description:"Example private activity",usageCount:7});
});
it("rejects tampering, wrong peers, direction swaps and message-ID substitutions",async()=>{
 const a=await createPairing("11:22"),b=parsePairing(pairingCode(a)),other=await createPairing("11:22"),packet=await seal(a,{value:1});
 await expect(openMessage(b,{...packet,ciphertext:(packet.ciphertext[0]==="A"?"B":"A")+packet.ciphertext.slice(1)})).rejects.toThrow();
 await expect(openMessage({...other,side:"b"},packet)).rejects.toThrow();
 await expect(openMessage(a,packet)).rejects.toThrow();
 await expect(openMessage(b,{...packet,id:"00000000-0000-4000-8000-000000000001"})).rejects.toThrow();
});
it("uses fresh nonces and parses only versioned complete pairing codes",async()=>{
 const a=await createPairing("11:22");const [one,two]=await Promise.all([seal(a,{same:true}),seal(a,{same:true})]);expect(one.nonce).not.toBe(two.nonce);
 expect(parsePairing(`https://example.com/#private-sync=${pairingCode(a)}`).secret).toBe(a.secret);
 expect(()=>parsePairing("not-a-code")).toThrow();
});
