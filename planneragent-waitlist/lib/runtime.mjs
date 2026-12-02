import {createInvite, chooseVision} from './vision.mjs';
import {campaign, evidenceEnd, suppression, RETENTION, batch} from './retention.mjs';
const PURPOSE = 'single-availability-announcement';
const CONSENT = 'availability-v2';
const PROVIDER_REFERENCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVIDENCE_STATUS = new Map([
  ['provider_accepted', 'accepted'], ['provider_delivered', 'delivered'],
  ['provider_failed', 'failed'], ['outcome_unverified', 'unknown'],
]);
const TTL = 24 * 60 * 60 * 1000;
const GENERIC = { message: 'If eligible, you will receive an email with the next step. Please check your inbox and spam folder.' };
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
const enc = new TextEncoder();
const hex = data => [...new Uint8Array(data)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async value => hex(await crypto.subtle.digest('SHA-256', enc.encode(value)));
const token = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const changes = result => (result.meta?.changes ?? 0) === 1;
const bounded = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const configured = value => bounded(value, 4096) && !/CONFIGURE|REPLACE_/.test(value);
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function origin(env) {
  const url = new URL(env.WAITLIST_PUBLIC_ORIGIN);
  if (url.protocol !== 'https:' || url.origin !== env.WAITLIST_PUBLIC_ORIGIN || url.hostname.endsWith('.invalid')) throw new Error('configuration');
  return url.origin;
}
function storageReady(env) {
  origin(env);
  if (!env.WAITLIST_DB) throw new Error('configuration');
}
function rateReady(env) {
  if (!configured(env.WAITLIST_RATE_HMAC_SECRET) || env.WAITLIST_RATE_HMAC_SECRET.length < 32) throw new Error('configuration');
}
function senderReady(env) {
  if (![env.WAITLIST_RESEND_API_KEY, env.WAITLIST_FROM].every(configured) || /[\r\n]/.test(env.WAITLIST_FROM)) throw new Error('configuration');
}
function confirmationEnabled(env) {
  return env.WAITLIST_PRIVACY_READY === 'true' && env.WAITLIST_CONFIRMATION_SEND_ENABLED === 'true';
}
function announcementEnabled(env) {
  return env.WAITLIST_PRIVACY_READY === 'true' && env.WAITLIST_SEND_ENABLED === 'true' &&
    env.WAITLIST_CONFIRMATION_SEND_ENABLED === 'false';
}
function admissionReady(env) {
  rateReady(env); senderReady(env);
  if (!confirmationEnabled(env) || ![env.WAITLIST_TURNSTILE_SECRET, env.WAITLIST_TURNSTILE_SITE_KEY].every(configured)) throw new Error('configuration');
}
function email(value) {
  if (!bounded(value, 254)) return null;
  const normalized = value.trim().toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(normalized) ? normalized : null;
}
async function body(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error('input');
  const reader = request.body?.getReader();
  if (!reader) throw new Error('input');
  let size = 0; const parts = [];
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 8192) { await reader.cancel(); throw new Error('input'); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('input');
  return parsed;
}
async function quota(env, subject, scope, now, duration, limit) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.WAITLIST_RATE_HMAC_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bucket = hex(await crypto.subtle.sign('HMAC', key, enc.encode(JSON.stringify([scope, Math.floor(now / duration), subject]))));
  await env.WAITLIST_DB.prepare('DELETE FROM waitlist_rate_limits WHERE expires_at < ?').bind(now).run();
  const row = await env.WAITLIST_DB.prepare('INSERT INTO waitlist_rate_limits (bucket,hits,expires_at) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=MIN(hits+1,?) RETURNING hits')
    .bind(bucket, now + duration, limit + 1).first();
  return row.hits <= limit;
}
async function rate(env, request, now) {
  const ip = request.headers.get('CF-Connecting-IP');
  return bounded(ip, 64) && await quota(env, ip, 'subscribe', now, 3600000, 5);
}
const throttled = (seconds = 60) => new Response(JSON.stringify({ message: 'Please try again later.' }), { status: 429, headers: { ...headers, 'Content-Type': 'application/json', 'Retry-After': String(seconds) } });
async function turnstile(env, request, value, fetcher) {
  if (!bounded(value, 2048)) return false;
  const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret: env.WAITLIST_TURNSTILE_SECRET, response: value,
      remoteip: request.headers.get('CF-Connecting-IP') }), signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true && result.hostname === new URL(origin(env)).hostname && result.action === 'waitlist';
}
async function send(env, fetcher, to, subject, text, idempotencyKey) {
  try {
    const response = await fetcher('https://api.resend.com/emails', { method: 'POST',
      headers: { Authorization: `Bearer ${env.WAITLIST_RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ from: env.WAITLIST_FROM, to: [to], subject, text }), signal: AbortSignal.timeout(10000) });
    if (!response.ok) return { status: response.status >= 400 && response.status < 500 && response.status !== 408 ? 'rejected' : 'unknown', id: null };
    const value = await response.json();
    return typeof value.id === 'string' && PROVIDER_REFERENCE.test(value.id) ? { status: 'accepted', id: value.id } : { status: 'unknown', id: null };
  } catch { return { status: 'unknown', id: null }; }
}
async function subscribe(request, env, fetcher, clock, now) {
  const value = await body(request);
  if (value.website) return json(GENERIC, 202);
  if (!await rate(env, request, now)) return throttled(3600);
  const address = email(value.email);
  if (!address || value.consent !== true) return json({ message: 'Enter a valid email address and accept the notification privacy information.' }, 400);
  if (value.consent_version !== CONSENT) return json({ code: 'CONSENT_VERSION_MISMATCH', message: 'Reload this page, read the current privacy information, and give your consent again.' }, 409);
  if (!await turnstile(env, request, value.turnstile, fetcher)) return json({ message: 'Please complete the security check again.' }, 400);
  const c=await campaign(env,now,true), digest=await suppression(env,address), db=env.WAITLIST_DB;
  if(await db.prepare('SELECT id FROM waitlist_subscribers WHERE suppression_hmac IS NULL LIMIT 1').first()) throw new Error('migration-pending');
  const id = crypto.randomUUID(), confirm = token(), revoke = token();
  const confirmHash = await sha(confirm), revokeHash = await sha(revoke);
  const inserted=await batch(db,[
    db.prepare(`INSERT INTO waitlist_subscribers
     (id,purpose,consent_version,consent_at,confirm_hash,confirm_until,revoke_hash,confirmation_status,created_at,suppression_hmac,contact_expires_at)
     SELECT ?,?,?,?,?,?,?,'reserved',?,?,? FROM waitlist_campaign WHERE id=1 AND closed_at IS NULL AND finalized_at IS NULL AND end_at>?
     ON CONFLICT(suppression_hmac) DO NOTHING`)
     .bind(id,PURPOSE,CONSENT,now,confirmHash,now+TTL,revokeHash,now,digest,Math.min(now+RETENTION.pending,evidenceEnd(c)),now),
    db.prepare('INSERT INTO waitlist_contacts(subscriber_id,email) SELECT id,? FROM waitlist_subscribers WHERE id=?').bind(address,id),
    db.prepare("INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at) SELECT ?,id,'consent','recorded',? FROM waitlist_subscribers WHERE id=?").bind(crypto.randomUUID(),now,id),
    db.prepare("INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at) SELECT ?,id,'confirmation','reserved',? FROM waitlist_subscribers WHERE id=?").bind(crypto.randomUUID(),now,id)
  ]);
  let subscriberId=id;
  if(!changes(inserted[0])) {
    const renewed=await db.prepare(`UPDATE waitlist_subscribers SET confirm_hash=?,confirm_until=?,revoke_hash=?,consent_version=?,consent_at=?,confirmation_status='reserved',confirmation_message_id=NULL
     WHERE suppression_hmac=? AND confirmed_at IS NULL AND revoked_at IS NULL AND erased_at IS NULL AND contact_expires_at>? AND confirm_until<?
     AND EXISTS(SELECT 1 FROM waitlist_campaign WHERE closed_at IS NULL AND finalized_at IS NULL AND end_at>?) RETURNING id`)
     .bind(confirmHash,now+TTL,revokeHash,CONSENT,now,digest,now,now,now).first();
    if(!renewed)return json(GENERIC,202);
    subscriberId=renewed.id;
    const recorded = clock();
    await db.prepare(`INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at)
      SELECT ?,id,'confirmation','reserved',? FROM waitlist_subscribers
      WHERE id=? AND confirm_hash=? AND ${liveDelivery}`)
      .bind(crypto.randomUUID(),recorded,subscriberId,confirmHash,...deliveryTimes(recorded)).run();
  }
  const base = origin(env);
  const text = `Confirm your request for one PlannerAgent.ai availability announcement:\n${base}/confirm.html#${confirm}\n\nThis link expires in 24 hours. This does not create a PlannerAgent account.\nCancel this request at any time:\n${base}/revoke.html#${revoke}\n\nIf you did not request this, ignore this email. Privacy: ${base}/privacy.html`;
  const confirmation = await db.prepare(`SELECT s.confirm_until,s.contact_expires_at,k.end_at FROM waitlist_subscribers s
    JOIN waitlist_contacts c ON c.subscriber_id=s.id CROSS JOIN waitlist_campaign k
    WHERE s.id=? AND s.confirm_hash=? AND s.confirmation_status='reserved' AND s.revoked_at IS NULL AND s.erased_at IS NULL
      AND k.id=1 AND k.closed_at IS NULL AND k.finalized_at IS NULL`).bind(subscriberId,confirmHash).first();
  if (!confirmation || !confirmationEnabled(env) ||
      !(clock() < Math.min(confirmation.confirm_until, confirmation.contact_expires_at, confirmation.end_at))) return json(GENERIC,202);
  const result = await send(env, fetcher, address, 'Confirm your PlannerAgent.ai notification', text, `waitlist-confirm-${confirmHash}`);
  const finished = clock();
  const current = `id=? AND confirm_hash=? AND confirmation_status='reserved' AND confirm_until>? AND ${liveDelivery}`;
  const args = [subscriberId,confirmHash,finished,...deliveryTimes(finished)];
  await batch(db,[
    db.prepare(`INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at,provider_message_id)
      SELECT ?,id,'confirmation',?,?,? FROM waitlist_subscribers WHERE ${current}`)
      .bind(crypto.randomUUID(),result.status,finished,result.id,...args),
    db.prepare(`UPDATE waitlist_subscribers SET confirmation_status=?,confirmation_message_id=? WHERE ${current}`)
      .bind(result.status,result.id,...args)
  ]);
  return json(GENERIC, 202);
}
async function capability(request, env, action, now) {
  rateReady(env);
  const value = await body(request);
  const ip = request.headers.get('CF-Connecting-IP');
  if (!bounded(ip, 64)) return throttled();
  const validFormat = typeof value.token === 'string' && /^[a-f0-9]{64}$/.test(value.token);
  if (action === 'confirm') {
    const c=await campaign(env,now,true);
    if (!await quota(env, ip, 'confirm-ip', now, 60000, 30)) return throttled();
    if (!validFormat) return json({ message: 'Invalid or expired link.' }, 400);
    const digest = await sha(value.token);
    if (!await quota(env, digest, 'confirm-token', now, 60000, 10)) return throttled();
    const row = await env.WAITLIST_DB.prepare('UPDATE waitlist_subscribers SET confirmed_at=COALESCE(confirmed_at,?),contact_expires_at=CASE WHEN confirmed_at IS NULL THEN ? ELSE contact_expires_at END WHERE confirm_hash=? AND confirm_until>=? AND revoked_at IS NULL AND erased_at IS NULL AND contact_expires_at>? AND EXISTS(SELECT 1 FROM waitlist_campaign WHERE closed_at IS NULL AND finalized_at IS NULL AND end_at>?) RETURNING id')
      .bind(now,evidenceEnd(c),digest,now,now,now).first();
    return row ? json({ message: 'Your request is confirmed. You will receive one availability announcement.' }) : json({ message: 'Invalid or expired link. You can request a new confirmation from the landing page.' }, 400);
  }
  // Valid revocation is independent of shared IP quotas. This indexed lookup
  // remains necessary under throttling: unknown callers cannot spend the
  // subscriber-specific replay quota or prevent the first withdrawal.
  const digest = validFormat ? await sha(value.token) : null;
  const row = digest ? await env.WAITLIST_DB.prepare('SELECT id,revoked_at FROM waitlist_subscribers WHERE revoke_hash=? OR announcement_revoke_hash=?').bind(digest, digest).first() : null;
  if (!row) {
    if (!await quota(env, ip, 'revoke-invalid-ip', now, 60000, 30)) return throttled();
    if (!validFormat) return json({ message: 'Invalid or expired link.' }, 400);
  } else {
    // Conditional write selects exactly one first withdrawal even under racing
    // requests; all losing requests take the same durable replay quota.
    const writes=await batch(env.WAITLIST_DB,[
      env.WAITLIST_DB.prepare("INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at) SELECT ?,id,'revocation','recorded',? FROM waitlist_subscribers WHERE id=? AND revoked_at IS NULL AND erased_at IS NULL").bind(crypto.randomUUID(),now,row.id),
      env.WAITLIST_DB.prepare('UPDATE waitlist_subscribers SET revoked_at=?,contact_expires_at=MIN(COALESCE(contact_expires_at,?),?) WHERE id=? AND revoked_at IS NULL').bind(now,now+RETENTION.reconciliation,now+RETENTION.reconciliation,row.id),
      env.WAITLIST_DB.prepare('DELETE FROM waitlist_vision_invites WHERE subscriber_id=?').bind(row.id)
    ]);
    const first=changes(writes[1]);
    if (!first && !await quota(env, row.id, 'revoke-replay', now, 60000, 10)) return throttled();
  }
  return json({ message: 'This request has been cancelled, if it was active.' });
}
// Identifying delivery records have the earlier contact or campaign retention deadline.
const liveDelivery = `erased_at IS NULL AND contact_expires_at>?
  AND EXISTS(SELECT 1 FROM waitlist_contacts WHERE subscriber_id=waitlist_subscribers.id)
  AND EXISTS(SELECT 1 FROM waitlist_campaign WHERE id=1 AND finalized_at IS NULL
    AND MIN(end_at,COALESCE(closed_at,end_at))+?>?)`;
const deliveryTimes = now => [now, RETENTION.reconciliation, now];
const announcementEligibility = `s.confirmed_at IS NOT NULL AND s.revoked_at IS NULL AND s.erased_at IS NULL
  AND s.contact_expires_at>? AND k.id=1 AND k.closed_at IS NULL AND k.finalized_at IS NULL AND k.end_at>?`;

async function reconcile(db, value, now) {
  const { subscriber_id: id, status, evidence_reason: reason, provider_message_id: reference } = value;
  if (Object.keys(value).some(key => !['subscriber_id','status','evidence_reason','provider_message_id'].includes(key)) ||
      !EVIDENCE_STATUS.has(reason) || EVIDENCE_STATUS.get(reason) !== status ||
      (Object.hasOwn(value, 'provider_message_id') && (typeof reference !== 'string' || !PROVIDER_REFERENCE.test(reference))) ||
      (status === 'unknown' && reference != null)) return json({ message: 'Structured evidence required.' }, 400);

  // Terminal outcomes are immutable. Never replace an established provider reference.
  const transition = `subscriber_id=? AND (status='reserved' OR (status='unknown' AND ?<>'unknown')
    OR (status='accepted' AND ? IN ('delivered','failed')))
    AND (? IS NULL OR provider_message_id IS NULL OR provider_message_id=?)
    AND EXISTS(SELECT 1 FROM waitlist_subscribers WHERE id=waitlist_announcement_attempts.subscriber_id
      AND announcement_revoke_hash IS NOT NULL AND ${liveDelivery})`;
  const args = [id,status,status,reference??null,reference??null,...deliveryTimes(now)];
  const eventId = crypto.randomUUID();
  const results = await batch(db,[
    db.prepare(`INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at,provider_message_id,note)
      SELECT ?,subscriber_id,'reconciliation',?,?,COALESCE(?,provider_message_id),? FROM waitlist_announcement_attempts WHERE ${transition}`)
      .bind(eventId,status,now,reference??null,reason,...args),
    db.prepare(`UPDATE waitlist_announcement_attempts SET status=?,updated_at=?,provider_message_id=COALESCE(?,provider_message_id)
      WHERE ${transition}`).bind(status,now,reference??null,...args),
    db.prepare(`DELETE FROM waitlist_contacts WHERE subscriber_id=? AND ?='delivered'
      AND EXISTS(SELECT 1 FROM waitlist_delivery_events WHERE id=?)`).bind(id,status,eventId)
  ]);
  if (!changes(results[1])) return json({ message: 'Attempt unavailable or transition not allowed.' },409);
  return json({ status });
}

async function announce(env, id, fetcher, clock) {
  if (!announcementEnabled(env)) return json({ message: 'Announcement disabled.' }, 503);
  senderReady(env);
  const availability = new URL(env.WAITLIST_AVAILABILITY_URL);
  if (availability.protocol !== 'https:') throw new Error('configuration');
  const db = env.WAITLIST_DB;
  const c = await campaign(env,clock());
  const reservedAt = clock();
  // The attempt and its queued-at retention deadline commit together.
  const [reserved] = await batch(db,[
    db.prepare(`INSERT INTO waitlist_announcement_attempts (subscriber_id,campaign,status,reserved_at,updated_at)
      SELECT s.id,'availability-v1','reserved',?,? FROM waitlist_subscribers s
      JOIN waitlist_contacts contact ON contact.subscriber_id=s.id CROSS JOIN waitlist_campaign k
      WHERE s.id=? AND ${announcementEligibility} ON CONFLICT(subscriber_id) DO NOTHING`)
      .bind(reservedAt,reservedAt,id,reservedAt,reservedAt),
    db.prepare(`UPDATE waitlist_subscribers SET contact_expires_at=MIN(contact_expires_at,?)
      WHERE id=? AND erased_at IS NULL AND EXISTS(SELECT 1 FROM waitlist_announcement_attempts
        WHERE subscriber_id=waitlist_subscribers.id AND reserved_at=? AND status='reserved')`)
      .bind(reservedAt+RETENTION.reconciliation,id,reservedAt)
  ]);
  if (!changes(reserved)) return json({ message: 'Not eligible or already attempted.' },409);
  let personalLink = availability.href;
  if (env.WAITLIST_VISION_ENABLED === 'true') {
    const now = clock();
    const subscriber = await db.prepare(`SELECT s.id,s.confirmed_at,contact.email FROM waitlist_subscribers s
      JOIN waitlist_contacts contact ON contact.subscriber_id=s.id CROSS JOIN waitlist_campaign k
      WHERE s.id=? AND ${announcementEligibility}`).bind(id,now,now).first();
    if (subscriber) personalLink = await createInvite(env,subscriber,subscriber.email,clock());
  }
  const revoke = token();
  const revokeHash = await sha(revoke);
  const now = clock();
  // Last durable authorization boundary: check current eligibility and reserve
  // the capability together. A later withdrawal cannot recall a provider call.
  const dispatch = announcementEnabled(env) ? await db.prepare(`UPDATE waitlist_subscribers AS s
    SET announcement_revoke_hash=? WHERE id=? AND announcement_revoke_hash IS NULL
    AND EXISTS(SELECT 1 FROM waitlist_contacts WHERE subscriber_id=s.id)
    AND EXISTS(SELECT 1 FROM waitlist_campaign k WHERE ${announcementEligibility})
    AND EXISTS(SELECT 1 FROM waitlist_announcement_attempts WHERE subscriber_id=s.id AND status='reserved')
    RETURNING contact_expires_at,(SELECT email FROM waitlist_contacts WHERE subscriber_id=waitlist_subscribers.id) AS email`)
    .bind(revokeHash,id,now,now).first() : null;
  if (!dispatch || !announcementEnabled(env) || !(clock() < Math.min(dispatch.contact_expires_at,c.end_at))) {
    await db.prepare(`UPDATE waitlist_announcement_attempts SET status='cancelled',updated_at=?
      WHERE subscriber_id=? AND status='reserved'
      AND EXISTS(SELECT 1 FROM waitlist_campaign WHERE id=1 AND finalized_at IS NULL)`).bind(clock(),id).run();
    return json({ status: 'cancelled' },409);
  }

  const result = await send(env,fetcher,dispatch.email,'PlannerAgent.ai is available',
    `PlannerAgent.ai is now available:\n${personalLink}\n\nThis is the single availability announcement you requested. No further messages will be sent. Cancel or withdraw this request: ${origin(env)}/revoke.html#${revoke}\nPrivacy: ${origin(env)}/privacy.html`,
    `waitlist-availability-v1-${id}`);
  const finished = clock();
  const current = `subscriber_id=? AND status='reserved' AND EXISTS(SELECT 1 FROM waitlist_subscribers
    WHERE id=waitlist_announcement_attempts.subscriber_id AND announcement_revoke_hash=? AND ${liveDelivery})`;
  const args = [id,revokeHash,...deliveryTimes(finished)];
  const writes = await batch(db,[
    db.prepare(`INSERT INTO waitlist_delivery_events(id,subscriber_id,kind,status,at,provider_message_id)
      SELECT ?,subscriber_id,'announcement',?,?,? FROM waitlist_announcement_attempts WHERE ${current}`)
      .bind(crypto.randomUUID(),result.status,finished,result.id,...args),
    db.prepare(`UPDATE waitlist_announcement_attempts SET status=?,updated_at=?,provider_message_id=? WHERE ${current}`)
      .bind(result.status,finished,result.id,...args)
  ]);
  return json({ status: changes(writes[1]) ? result.status : 'unrecorded' },202);
}

async function authorized(request, env) {
  if (!configured(env.WAITLIST_ADMIN_TOKEN) || env.WAITLIST_ADMIN_TOKEN.length < 32) return false;
  const header = request.headers.get('Authorization') ?? '';
  if (!header.startsWith('Bearer ') || header.length > 4200) return false;
  const a = await sha(header.slice(7)), b = await sha(env.WAITLIST_ADMIN_TOKEN);
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function admin(request, env, action, fetcher, clock, now) {
  if (!await authorized(request, env)) return json({ message: 'Unauthorized.' }, 401);
  const value = await body(request);
  if(action==='close') {
    await campaign(env,now);
    await env.WAITLIST_DB.prepare('UPDATE waitlist_campaign SET closed_at=COALESCE(closed_at,MIN(end_at,?)) WHERE id=1').bind(now).run();
    return json({message:'Campaign permanently closed.'});
  }
  if (!/^[a-f0-9-]{36}$/.test(value.subscriber_id ?? '')) return json({ message: 'Invalid subscriber identifier.' }, 400);
  if (action === 'status') {
    const attempt = await env.WAITLIST_DB.prepare('SELECT campaign,status,reserved_at,updated_at,provider_message_id FROM waitlist_announcement_attempts WHERE subscriber_id=?').bind(value.subscriber_id).first();
    return json({ attempt });
  }
  if (action === 'reconcile') return await reconcile(env.WAITLIST_DB,value,clock());
  return await announce(env,value.subscriber_id,fetcher,clock);
}

export async function handle(request, env, deps = {}) {
  const fetcher = deps.fetch ?? globalThis.fetch;
  const clock = deps.now ?? Date.now;
  const now = clock();
  try {
    const url = new URL(request.url);
    const action = url.pathname.replace(/^\/api\/waitlist\/?/, '');
    if (!['vision','config','subscribe','confirm','revoke','admin/announce','admin/status','admin/reconcile','admin/close'].includes(action)) return json({ message: 'Not found.' }, 404);
    storageReady(env);
    if (url.origin !== origin(env)) return json({ message: 'Origin not allowed.' }, 403);
    // Do not populate the legacy client's consent_version from the server.
    if (action === 'config' && request.method === 'GET') { admissionReady(env); await campaign(env,now,true); return json({ site_key: env.WAITLIST_TURNSTILE_SITE_KEY, notice_consent_version: CONSENT }); }
    if (request.method !== 'POST') return json({ message: 'Method not allowed.' }, 405);
    const suppliedOrigin = request.headers.get('Origin');
    if ((!action.startsWith('admin/') && suppliedOrigin !== origin(env)) || (suppliedOrigin && suppliedOrigin !== origin(env))) return json({ message: 'Origin not allowed.' }, 403);
    if (action === 'vision') return json(await chooseVision(env,await body(request),now));
    if (action === 'subscribe') { admissionReady(env); await campaign(env,now,true); return await subscribe(request, env, fetcher, clock, now); }
    if (action === 'confirm' || action === 'revoke') return await capability(request, env, action, now);
    return await admin(request, env, action.slice(6), fetcher, clock, now);
  } catch (error) {
    if (error instanceof SyntaxError || error?.message === 'input') return json({ message: 'Invalid request.' }, 400);
    // Never echo input, provider responses, tokens, addresses or configuration.
    return json({ message: 'Service temporarily unavailable. Please try again later.' }, 503);
  }
}
