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

const SUBJECT_BATCH = 100;
const LEGACY_BATCH = 8;
const cutoff = 'MIN(end_at,COALESCE(closed_at,end_at))+?';
const dueSubjects = `erased_at IS NULL
 AND (contact_expires_at IS NULL OR contact_expires_at<=?
  OR EXISTS(SELECT 1 FROM waitlist_campaign WHERE id=1 AND ${cutoff}<=?))
 AND EXISTS(SELECT 1 FROM waitlist_campaign WHERE id=1 AND finalized_at IS NULL)`;
const dueInvites = `expires_at<=? OR proof_until<=? OR NOT EXISTS(
 SELECT 1 FROM waitlist_subscribers s WHERE s.id=waitlist_vision_invites.subscriber_id
 AND s.revoked_at IS NULL AND s.erased_at IS NULL)`;
const changed = result => result.meta?.changes ?? 0;

async function recoverLegacy(db, env, end, now) {
 const legacy = (await db.prepare(`SELECT s.id,c.email FROM waitlist_subscribers s
  JOIN waitlist_contacts c ON c.subscriber_id=s.id
  WHERE s.suppression_hmac IS NULL AND s.erased_at IS NULL ORDER BY s.id LIMIT ?`).bind(LEGACY_BATCH).all()).results;
 const updates = [];
 for (const row of legacy) {
  const digest = await suppression(env,row.email.trim().toLowerCase());
  updates.push(db.prepare(`UPDATE waitlist_subscribers SET suppression_hmac=?,contact_expires_at=MIN(
   COALESCE(contact_expires_at,?),CASE WHEN confirmed_at IS NULL THEN COALESCE(created_at+?,?) ELSE ? END,
   COALESCE(revoked_at+?,?),
   COALESCE((SELECT reserved_at+? FROM waitlist_announcement_attempts WHERE subscriber_id=waitlist_subscribers.id),?))
   WHERE id=? AND suppression_hmac IS NULL AND erased_at IS NULL
   AND EXISTS(SELECT 1 FROM waitlist_campaign WHERE id=1 AND finalized_at IS NULL)`)
   .bind(digest,end,RETENTION.pending,now,end,RETENTION.reconciliation,end,RETENTION.reconciliation,end,row.id));
 }
 if (updates.length) await batch(db,updates);
}

async function eraseDue(db, now) {
 // Do not delete the only source of a legacy suppression digest. A legacy
 // subject with no contact can still have other identifying evidence erased.
 const due = `SELECT id FROM waitlist_subscribers WHERE ${dueSubjects}
  AND (suppression_hmac IS NOT NULL OR NOT EXISTS(
   SELECT 1 FROM waitlist_contacts WHERE subscriber_id=waitlist_subscribers.id))
  ORDER BY id LIMIT ${SUBJECT_BATCH}`;
 const args = [now, RETENTION.reconciliation, now];
 const results = await batch(db,[
  db.prepare(`DELETE FROM waitlist_contacts WHERE subscriber_id IN (${due})`).bind(...args),
  db.prepare(`DELETE FROM waitlist_delivery_events WHERE subscriber_id IN (${due})`).bind(...args),
  db.prepare(`DELETE FROM waitlist_vision_invites WHERE subscriber_id IN (${due})`).bind(...args),
  db.prepare(`UPDATE waitlist_announcement_attempts SET provider_message_id=NULL WHERE subscriber_id IN (${due})`).bind(...args),
  db.prepare(`UPDATE waitlist_subscribers SET erased_at=?,consent_version=NULL,consent_at=NULL,confirm_hash=NULL,
   confirm_until=NULL,revoke_hash=NULL,announcement_revoke_hash=NULL,confirmation_message_id=NULL,created_at=NULL
   WHERE id IN (${due})`).bind(now,...args)
 ]);
 return changed(results[4]);
}

async function drainSealed(db) {
 const selected = `SELECT id FROM waitlist_subscribers ORDER BY id LIMIT ${SUBJECT_BATCH}`;
 const results = await batch(db,[
  db.prepare(`INSERT INTO waitlist_terminal_counts(kind,status,total)
   SELECT 'announcement',status,count(*) FROM waitlist_announcement_attempts WHERE subscriber_id IN (${selected})
   GROUP BY status ON CONFLICT(kind,status) DO UPDATE SET total=total+excluded.total`),
  db.prepare(`INSERT INTO waitlist_terminal_counts(kind,status,total)
   SELECT 'confirmation',confirmation_status,count(*) FROM waitlist_subscribers WHERE id IN (${selected})
   GROUP BY confirmation_status ON CONFLICT(kind,status) DO UPDATE SET total=total+excluded.total`),
  db.prepare(`DELETE FROM waitlist_vision_invites WHERE subscriber_id IN (${selected})`),
  db.prepare(`DELETE FROM waitlist_contacts WHERE subscriber_id IN (${selected})`),
  db.prepare(`DELETE FROM waitlist_delivery_events WHERE subscriber_id IN (${selected})`),
  db.prepare(`DELETE FROM waitlist_announcement_attempts WHERE subscriber_id IN (${selected})`),
  db.prepare(`DELETE FROM waitlist_subscribers WHERE id IN (${selected})`)
 ]);
 return changed(results[6]);
}

// One bounded pass: at most 8 D1 calls and 20 SQL statements, counting all batch members.
export async function maintain(env, now) {
 if (!Number.isSafeInteger(now)) throw new Error('input');
 const db = env.WAITLIST_DB;
 const c = await campaign(env,now);
 // Seal durably before any terminal aggregation or deletion. Retrying an
 // interrupted drain consumes only the subjects still present in storage.
 const sealed = await db.prepare(`UPDATE waitlist_campaign SET finalized_at=COALESCE(finalized_at,${cutoff})
  WHERE id=1 AND (finalized_at IS NOT NULL OR ${cutoff}<=?) RETURNING finalized_at`)
  .bind(RETENTION.reconciliation,RETENTION.reconciliation,now).first();
 let erased = 0, drained = 0;
 if (sealed) {
  drained = await drainSealed(db);
 } else {
  await recoverLegacy(db,env,evidenceEnd(c),now);
  erased = await eraseDue(db,now);
 }
 // Also clear orphan invitations, including those without a subject to drain.
 await batch(db,[
  db.prepare(`DELETE FROM waitlist_vision_invites WHERE token_hash IN (
   SELECT token_hash FROM waitlist_vision_invites WHERE ? OR ${dueInvites} ORDER BY token_hash LIMIT ${SUBJECT_BATCH})`)
   .bind(sealed ? 1 : 0,now,now),
  db.prepare(`DELETE FROM waitlist_rate_limits WHERE bucket IN (
   SELECT bucket FROM waitlist_rate_limits WHERE expires_at<=? ORDER BY expires_at,bucket LIMIT ${SUBJECT_BATCH})`).bind(now)
 ]);

 const residual = await db.prepare(`SELECT finalized_at IS NOT NULL AS sealed,
  (EXISTS(SELECT 1 FROM waitlist_subscribers) OR EXISTS(SELECT 1 FROM waitlist_contacts)
   OR EXISTS(SELECT 1 FROM waitlist_delivery_events) OR EXISTS(SELECT 1 FROM waitlist_announcement_attempts)
   OR EXISTS(SELECT 1 FROM waitlist_vision_invites)) AS subject_evidence,
  EXISTS(SELECT 1 FROM waitlist_subscribers WHERE suppression_hmac IS NULL) AS legacy,
  EXISTS(SELECT 1 FROM waitlist_subscribers WHERE ${dueSubjects}) AS due_contacts,
  EXISTS(SELECT 1 FROM waitlist_vision_invites WHERE ${dueInvites}) AS due_invites,
  EXISTS(SELECT 1 FROM waitlist_rate_limits WHERE expires_at<=?) AS due_rate_limits
  FROM waitlist_campaign WHERE id=1`).bind(now,RETENTION.reconciliation,now,now,now,now).first();
 const finalized = Boolean(residual.sealed);
 const subjectEvidence = Boolean(residual.subject_evidence);
 const pending = Number(finalized ? subjectEvidence : Boolean(residual.legacy || residual.due_contacts || residual.due_invites)) +
  Number(Boolean(residual.due_rate_limits));
 return { erased, drained, pending, finalized, terminalComplete: finalized && pending === 0,
  backlog: { legacy: Boolean(residual.legacy), dueContacts: Boolean(residual.due_contacts),
   dueInvites: Boolean(residual.due_invites), expiredRateLimits: Boolean(residual.due_rate_limits),
   sealedSubjectEvidence: finalized && subjectEvidence } };
}
