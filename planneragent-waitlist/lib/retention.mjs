import {purgeInvites} from './vision.mjs';
const DAY = 86400000;
export const RETENTION = { pending: 7 * DAY, reconciliation: 30 * DAY };
const enc = new TextEncoder();
const hex = data => [...new Uint8Array(data)].map(x=>x.toString(16).padStart(2,'0')).join('');
export async function suppression(env, address) {
 const secret=env.WAITLIST_SUPPRESSION_HMAC_SECRET;
 if(typeof secret!=='string'||secret.length<32||/CONFIGURE|REPLACE_/.test(secret)||secret===env.WAITLIST_RATE_HMAC_SECRET)throw new Error('configuration');
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return hex(await crypto.subtle.sign('HMAC',key,enc.encode(JSON.stringify(['availability-v1',address]))));
}
export async function batch(db, statements) {
 const results=await db.batch(statements);
 if(results.some(x=>x.success===false))throw new Error('database');
 return results;
}
export async function campaign(env, now, requireOpen=false) {
 const value=env.WAITLIST_CAMPAIGN_END_AT;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/.test(value))throw new Error('configuration');
 const end=Date.parse(value);
 if(!Number.isSafeInteger(end)||new Date(end).toISOString()!==value)throw new Error('configuration');
 const check=await suppression(env,'key-continuity-check');
 const db=env.WAITLIST_DB;
 await db.prepare('INSERT INTO waitlist_campaign(id,end_at,key_check) VALUES (1,?,?) ON CONFLICT(id) DO NOTHING').bind(end,check).run();
 const row=await db.prepare('SELECT * FROM waitlist_campaign WHERE id=1').first();
 if(row.end_at!==end||row.key_check!==check)throw new Error('configuration');
 if(requireOpen&&(now>=row.end_at||row.closed_at!==null||row.finalized_at!==null))throw new Error('campaign-closed');
 return row;
}
export function evidenceEnd(c) {return Math.min(c.end_at,c.closed_at??c.end_at)+RETENTION.reconciliation;}

// Deterministic in supplied time, bounded to 100 subjects per phase; no network.
// Repeat until pending=0. Each erasure/archive group is one D1 transaction.
export async function maintain(env, now) {
 if(!Number.isSafeInteger(now))throw new Error('input');
 const db=env.WAITLIST_DB,c=await campaign(env,now),end=evidenceEnd(c);
 await purgeInvites(env,now);
 const legacy=(await db.prepare('SELECT s.id,c.email FROM waitlist_subscribers s JOIN waitlist_contacts c ON c.subscriber_id=s.id WHERE s.suppression_hmac IS NULL LIMIT 100').all()).results;
 for(const row of legacy){
  const digest=await suppression(env,row.email.trim().toLowerCase());
  await db.prepare(`UPDATE waitlist_subscribers SET suppression_hmac=?,contact_expires_at=MIN(
   CASE WHEN confirmed_at IS NULL THEN created_at+? ELSE ? END,
   COALESCE(revoked_at+?,?),
   COALESCE((SELECT reserved_at+? FROM waitlist_announcement_attempts WHERE subscriber_id=waitlist_subscribers.id),?)) WHERE id=? AND suppression_hmac IS NULL`)
   .bind(digest,RETENTION.pending,end,RETENTION.reconciliation,end,RETENTION.reconciliation,end,row.id).run();
 }
 await db.prepare('UPDATE waitlist_subscribers SET contact_expires_at=MIN(contact_expires_at,?) WHERE contact_expires_at>?').bind(end,end).run();
 // Re-evaluate eligibility inside the transaction; a concurrent confirmation
 // may have extended the original pending deadline before this batch starts.
 const due='SELECT id FROM waitlist_subscribers WHERE contact_expires_at<=? AND erased_at IS NULL ORDER BY id LIMIT 100';
 const results=await batch(db,[
  db.prepare(`DELETE FROM waitlist_contacts WHERE subscriber_id IN (${due})`).bind(now),
  db.prepare(`DELETE FROM waitlist_delivery_events WHERE subscriber_id IN (${due})`).bind(now),
  db.prepare(`UPDATE waitlist_announcement_attempts SET provider_message_id=NULL WHERE subscriber_id IN (${due})`).bind(now),
  db.prepare(`UPDATE waitlist_subscribers SET erased_at=?,consent_version=NULL,consent_at=NULL,confirm_hash=NULL,confirm_until=NULL,confirmation_message_id=NULL,created_at=NULL WHERE id IN (${due})`).bind(now,now)
 ]);
 if(now>=end){
  // Seal before individual evidence expires. Late outcomes cannot recreate
  // subjects; unresolved attempts remain conservatively counted as uncertain.
  await db.prepare('UPDATE waitlist_campaign SET finalized_at=COALESCE(finalized_at,?) WHERE id=1').bind(end).run();
  const selected='SELECT id FROM waitlist_subscribers ORDER BY id LIMIT 100';
  await batch(db,[
   db.prepare(`INSERT INTO waitlist_terminal_counts(kind,status,total) SELECT 'announcement',status,count(*) FROM waitlist_announcement_attempts WHERE subscriber_id IN (${selected}) GROUP BY status ON CONFLICT(kind,status) DO UPDATE SET total=total+excluded.total`),
   db.prepare(`INSERT INTO waitlist_terminal_counts(kind,status,total) SELECT 'confirmation',confirmation_status,count(*) FROM waitlist_subscribers WHERE id IN (${selected}) GROUP BY confirmation_status ON CONFLICT(kind,status) DO UPDATE SET total=total+excluded.total`),
   db.prepare(`DELETE FROM waitlist_contacts WHERE subscriber_id IN (${selected})`),
   db.prepare(`DELETE FROM waitlist_delivery_events WHERE subscriber_id IN (${selected})`),
   db.prepare(`DELETE FROM waitlist_announcement_attempts WHERE subscriber_id IN (${selected})`),
   db.prepare(`DELETE FROM waitlist_subscribers WHERE id IN (${selected})`)
  ]);
 }
 await db.prepare('DELETE FROM waitlist_rate_limits WHERE expires_at<=?').bind(now).run();
 const pending=await db.prepare('SELECT count(*) AS n FROM waitlist_subscribers WHERE suppression_hmac IS NULL OR (erased_at IS NULL AND contact_expires_at<=?) OR ?').bind(now,now>=end?1:0).first();
 return {erased:results[0].meta?.changes??0,pending:pending.n,finalized:now>=end};
}
