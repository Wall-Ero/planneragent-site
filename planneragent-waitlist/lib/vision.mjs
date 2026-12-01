// No principal/session authority. Redemption is a private service-binding API,
// deliberately not exposed by the Pages router.
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g), x=>parseInt(x,16));
export const secretToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async s => hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));
function config(env) {
 if(env.WAITLIST_VISION_ENABLED!=='true')throw new Error('disabled');
 if(!/^[a-f0-9]{64}$/.test(env.WAITLIST_VISION_ENCRYPTION_KEY??''))throw new Error('configuration');
 const ttl=Number(env.WAITLIST_VISION_TTL_MS??900000);
 if(!Number.isSafeInteger(ttl)||ttl<60000||ttl>3600000)throw new Error('configuration');
 return ttl;
}
async function key(env) {config(env);return crypto.subtle.importKey('raw',unhex(env.WAITLIST_VISION_ENCRYPTION_KEY),'AES-GCM',false,['encrypt','decrypt']);}
export async function createInvite(env, subscriber, email, now) {
 const ttl=config(env), token=secretToken(), hash=await digest(token), iv=crypto.getRandomValues(new Uint8Array(12));
 const sealed=hex(iv)+hex(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(hash)},await key(env),enc.encode(email)));
 await env.WAITLIST_DB.prepare(`INSERT INTO waitlist_vision_invites(token_hash,subscriber_id,verification_reference,verified_at,sealed_email,expires_at)
 SELECT ?,id,?,confirmed_at,?,? FROM waitlist_subscribers WHERE id=? AND confirmed_at IS NOT NULL AND revoked_at IS NULL AND erased_at IS NULL AND contact_expires_at>?`)
 .bind(hash,`waitlist-confirmation:${subscriber.id}:${subscriber.confirmed_at}`,sealed,now+ttl,subscriber.id,now).run();
 return `${env.WAITLIST_PUBLIC_ORIGIN}/vision.html#${token}`;
}
export async function purgeInvites(env,now) {
 await env.WAITLIST_DB.prepare(`DELETE FROM waitlist_vision_invites WHERE expires_at<=? OR proof_until<=? OR subscriber_id IN (SELECT id FROM waitlist_subscribers WHERE revoked_at IS NOT NULL)` ).bind(now,now).run();
}
export async function chooseVision(env,value,now) {
 config(env);await purgeInvites(env,now);
 if(!/^[a-f0-9]{64}$/.test(value.token??'')||!['same','different'].includes(value.choice))throw new Error('input');
 const hash=await digest(value.token);
 if(value.choice==='different') {
  // No email or verification evidence crosses this branch.
  const row=await env.WAITLIST_DB.prepare('DELETE FROM waitlist_vision_invites WHERE token_hash=? AND code_hash IS NULL AND expires_at>? AND NOT EXISTS(SELECT 1 FROM waitlist_subscribers s WHERE s.id=subscriber_id AND s.revoked_at IS NOT NULL) RETURNING token_hash').bind(hash,now).first();
  if(!row)throw new Error('input');
  return {status:'NEW_EMAIL_REQUIRED',message:'Continue in VISION and verify your chosen email using PlannerAgent.'};
 }
 // Core must first supply a random, browser-bound transaction challenge.
 if(!/^[a-f0-9]{64}$/.test(value.binding??''))throw new Error('input');
 const code=secretToken();
 const row=await env.WAITLIST_DB.prepare(`UPDATE waitlist_vision_invites SET code_hash=?,binding_hash=?,proof_until=MIN(expires_at,?) WHERE token_hash=? AND code_hash IS NULL AND expires_at>? AND NOT EXISTS(SELECT 1 FROM waitlist_subscribers s WHERE s.id=subscriber_id AND s.revoked_at IS NOT NULL) RETURNING token_hash`)
 .bind(await digest(code),await digest(value.binding),now+120000,hash,now).first();
 if(!row)throw new Error('input');
 return {status:'HANDOFF_PREPARED',code,message:'Proof prepared. Core acceptance is required.'};
}
export async function redeemVision(env,{code,binding,audience},now) {
 config(env);await purgeInvites(env,now);
 if(audience!=='planneragent-core'||!(/^[a-f0-9]{64}$/.test(code??'')&&/^[a-f0-9]{64}$/.test(binding??'')))throw new Error('input');
 // Caller authentication is the private service binding, never browser input.
 const row=await env.WAITLIST_DB.prepare(`DELETE FROM waitlist_vision_invites WHERE code_hash=? AND binding_hash=? AND expires_at>? AND proof_until>? AND NOT EXISTS(SELECT 1 FROM waitlist_subscribers s WHERE s.id=subscriber_id AND s.revoked_at IS NOT NULL) RETURNING *`)
 .bind(await digest(code),await digest(binding),now,now).first();
 if(!row)throw new Error('input');
 const sealed=unhex(row.sealed_email), email=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:sealed.slice(0,12),additionalData:enc.encode(row.token_hash)},await key(env),sealed.slice(12)));
 return {version:1,issuer:'planneragent:waitlist',audience,email,verification_reference:row.verification_reference,verified_at:row.verified_at,invitation_confirmed_at:now,issued_at:now,expires_at:Math.min(row.expires_at,now+60000),jti:await digest(code),scope:'email-ownership-only'};
}
