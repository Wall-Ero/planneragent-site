import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { maintain } from '../lib/retention.mjs';
import { handle } from '../lib/runtime.mjs';
import worker from '../mvp-worker-entry.mjs';

const day = 86400000;
const start = Date.parse('2028-09-10T12:00:00Z');
const end = '2028-09-30T22:00:00.000Z';
const terminal = Date.parse(end) + 30 * day;
const origin = 'https://waitlist.example.test';

function fixture(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  for (const file of ['0001_waitlist.sql', '0002_retention.sql', '0003_vision_handoff.sql']) {
    sql.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  }
  const f = { sql, calls: 0, statements: 0, maxCalls: 50, interrupt: null };
  function charge(count) {
    if (++f.calls > f.maxCalls) throw new Error('synthetic query budget exhausted');
    f.statements += count;
  }
  function statement(query, values = []) {
    const prepared = sql.prepare(query);
    const run = () => ({ success: true, meta: { changes: prepared.run(...values).changes } });
    return { query, execute: run,
      bind: (...args) => statement(query, args),
      first() { charge(1); return prepared.get(...values); },
      all() { charge(1); return { results: prepared.all(...values) }; },
      run() { charge(1); return run(); },
    };
  }
  f.env = { WAITLIST_DB: { prepare: statement, batch(items) {
    charge(items.length);
    sql.exec('BEGIN');
    try {
      const results = items.map(item => {
        const result = item.execute();
        if (f.interrupt && item.query.includes(f.interrupt)) throw new Error('synthetic interruption');
        return result;
      });
      sql.exec('COMMIT');
      return results;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  } }, WAITLIST_CAMPAIGN_END_AT: end, WAITLIST_SUPPRESSION_HMAC_SECRET: 's'.repeat(32),
  WAITLIST_RATE_HMAC_SECRET: 'r'.repeat(32), WAITLIST_PUBLIC_ORIGIN: origin };
  f.count = table => sql.prepare('SELECT count(*) AS n FROM ' + table).get().n;
  f.subject = (id, opts = {}) => {
    const { legacy = false, confirmed = false, expiry = start + 7 * day, token = null } = opts;
    sql.prepare(`INSERT INTO waitlist_subscribers
      (id,purpose,consent_version,consent_at,confirmed_at,confirm_hash,confirm_until,revoke_hash,
       confirmation_status,confirmation_message_id,created_at,suppression_hmac,contact_expires_at)
      VALUES (?,'single-availability-announcement','availability-v2',?,?,?,?,?,'accepted','synthetic-ref',?,?,?)`)
      .run(id,start,confirmed ? start : null,token && createHash('sha256').update(token).digest('hex'),
        start+day,'revoke-'+id,start,legacy ? null : 'digest-'+id,expiry);
    sql.prepare('INSERT INTO waitlist_contacts VALUES (?,?)').run(id,id+'@example.test');
  };
  f.invite = (id, expires, proof = null) => sql.prepare(`INSERT INTO waitlist_vision_invites
    (token_hash,subscriber_id,verification_reference,verified_at,sealed_email,expires_at,proof_until)
    VALUES(?,?,'synthetic',?,'synthetic',?,?)`).run('invite-'+id,id,start,expires,proof);
  f.pass = now => { f.calls = 0; f.statements = 0; return maintain(f.env, now); };
  return f;
}

test('hourly handler uses execution time after missed ticks and exposes no maintenance route', async t => {
  const f = fixture(t);
  f.subject('due-late');
  const log = [];
  const originalNow = Date.now;
  const originalLog = console.log;
  const originalFetch = globalThis.fetch;
  try {
    Date.now = () => start + 8 * day;
    console.log = line => log.push(JSON.parse(line));
    globalThis.fetch = () => { throw new Error('Unexpected provider call'); };
    await worker.scheduled({ scheduledTime: start + day, cron: '0 * * * *' }, f.env);
    assert.equal(f.count('waitlist_contacts'), 0);
    assert.equal(log.length, 1);
    assert.equal(log[0].startedAt, start + 8 * day);
    assert.equal(log[0].outcome, 'completed');
    assert.equal(log[0].terminalComplete, false);
    assert.doesNotMatch(JSON.stringify(log), /due-late|example\.test|synthetic-ref/);
    const request = new Request(origin + '/api/waitlist/maintenance');
    assert.equal((await worker.fetch(request, f.env)).status, 404);
    assert.equal((await worker.fetch(new Request(origin + '/api/waitlist/vision'), f.env)).status, 404);
  } finally { Date.now = originalNow; console.log = originalLog; globalThis.fetch = originalFetch; }
});

test('first confirmation transitions retention and replays never extend an earlier deadline', async t => {
  const f = fixture(t);
  const token = 'a'.repeat(64);
  f.subject('pending', { token });
  const call = (now, ip) => handle(new Request(origin+'/api/waitlist/confirm', {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({ token }),
  }), f.env, { now: () => now, fetch: () => { throw new Error('Unexpected provider call'); } });
  const row = () => f.sql.prepare('SELECT confirmed_at,contact_expires_at FROM waitlist_subscribers').get();
  assert.equal((await call(start+10,'192.0.2.1')).status, 200);
  assert.equal(row().confirmed_at, start+10);
  assert.equal(row().contact_expires_at, terminal);
  f.sql.prepare('UPDATE waitlist_subscribers SET contact_expires_at=?').run(start+100);
  assert.equal((await call(start+25,'192.0.2.2')).status, 200);
  assert.equal(row().confirmed_at, start+10);
  assert.equal(row().contact_expires_at, start+100);
  assert.equal((await call(start+100,'192.0.2.3')).status, 400);
});

test('bounded nonterminal pass erases overdue contacts and ancillary records at their exact deadlines', async t => {
  const f = fixture(t);
  const now = start + 7 * day;
  for (let i=0; i<125; i++) f.subject('due-'+String(i).padStart(3,'0'));
  f.subject('later', { expiry: now+1 });
  f.subject('revoked', { expiry: now+day });
  f.subject('proof-expired', { expiry: now+day });
  f.subject('already-erased', { expiry: now+day });
  f.sql.exec("UPDATE waitlist_subscribers SET revoked_at=1 WHERE id='revoked'; UPDATE waitlist_subscribers SET erased_at=1 WHERE id='already-erased'; DELETE FROM waitlist_contacts WHERE subscriber_id='already-erased'");
  f.invite('due-000', now+day);
  f.invite('later', now);
  f.invite('revoked', now+day);
  f.invite('proof-expired', now+day, now);
  f.invite('already-erased', now+day);
  f.invite('orphan', now+day);
  f.sql.exec("INSERT INTO waitlist_delivery_events VALUES ('test-event','due-000','confirmation','accepted',1,'synthetic-ref',NULL)");
  f.sql.exec("INSERT INTO waitlist_announcement_attempts VALUES ('due-000','availability-v1','accepted',1,1,'synthetic-ref')");
  const rate = f.sql.prepare('INSERT INTO waitlist_rate_limits VALUES (?,1,?)');
  for (let i=0; i<101; i++) rate.run('expired-'+i,now);
  rate.run('future',now+1);
  const first = await f.pass(now);
  assert.equal(first.erased,100);
  assert.equal(first.backlog.dueContacts,true);
  assert.equal(first.backlog.expiredRateLimits,true);
  assert.equal(f.count('waitlist_vision_invites'),0);
  assert.equal(f.count('waitlist_delivery_events'),0);
  const erased = f.sql.prepare("SELECT * FROM waitlist_subscribers WHERE id='due-000'").get();
  for (const key of ['consent_at','consent_version','revoke_hash','announcement_revoke_hash',
    'confirmation_message_id','confirm_hash','confirm_until','created_at']) assert.equal(erased[key], null);
  assert.equal(erased.suppression_hmac,'digest-due-000');
  assert.equal(f.sql.prepare('SELECT provider_message_id FROM waitlist_announcement_attempts').get().provider_message_id,null);
  assert.equal(f.count('waitlist_contacts'),28);
  assert.equal((await f.pass(now)).pending,0);
  assert.equal(f.count('waitlist_contacts'),3);
  assert.equal(f.count('waitlist_rate_limits'),1);
  assert.equal((await f.pass(now)).erased,0);
});

test('legacy backlog beyond 100 remains recoverable below the per-invocation budget', async t => {
  const f = fixture(t);
  const now = start + 7 * day;
  for (let i=0; i<105; i++) f.subject('legacy-'+String(i).padStart(3,'0'), { legacy: true, expiry: null });
  f.maxCalls = 5;
  await assert.rejects(f.pass(now), /budget exhausted/);
  assert.equal(f.count('waitlist_contacts'),105);
  f.maxCalls = 50;
  let result;
  const legacy = () => f.sql.prepare('SELECT count(*) AS n FROM waitlist_subscribers WHERE suppression_hmac IS NULL').get().n;
  for (let i=0; i<14; i++) {
    const before = legacy();
    result = await f.pass(now);
    assert.ok(f.calls <= 8 && f.statements <= 20, String([f.calls,f.statements]));
    assert.ok(before - legacy() <= 8);
  }
  assert.equal(result.pending,0);
  assert.equal(f.count('waitlist_contacts'),0);
  assert.equal(f.count('waitlist_subscribers'),105);
});

test('terminal sealing survives interrupted transactions and concurrent drains count subjects once', async t => {
  const f = fixture(t);
  const early = start + day;
  await f.pass(start);
  f.sql.prepare('UPDATE waitlist_campaign SET closed_at=?').run(early);
  const finalTime = early + 30 * day;
  for (let i=0; i<205; i++) f.subject('terminal-'+String(i).padStart(3,'0'), { confirmed: true, expiry: terminal });
  const addAttempt = f.sql.prepare(`INSERT INTO waitlist_announcement_attempts VALUES (?,'availability-v1',?,1,1,'synthetic-ref')`);
  for (let i=0; i<205; i++) addAttempt.run('terminal-'+String(i).padStart(3,'0'), i<200 ? 'accepted' : 'reserved');
  for (let i=0; i<101; i++) f.invite('orphan-'+i, terminal+day);
  assert.equal((await f.pass(finalTime-1)).finalized,false);
  // Add residual orphans after the pre-terminal expiry pass.
  for (let i=0; i<105; i++) f.invite('residual-'+i, terminal+day);
  f.interrupt = "SELECT 'confirmation'";
  await assert.rejects(f.pass(finalTime), /interruption/);
  assert.equal(f.sql.prepare('SELECT finalized_at FROM waitlist_campaign').get().finalized_at,finalTime);
  assert.equal(f.count('waitlist_terminal_counts'),0);
  assert.equal(f.count('waitlist_subscribers'),205);
  f.interrupt = null;
  const first = await f.pass(finalTime);
  assert.equal(first.finalized,true);
  assert.equal(first.terminalComplete,false);
  assert.equal(first.backlog.sealedSubjectEvidence,true);
  await Promise.all([maintain(f.env, finalTime), maintain(f.env, finalTime)]);
  const last = await f.pass(finalTime);
  assert.equal(last.terminalComplete,true);
  for (const table of ['waitlist_subscribers','waitlist_contacts','waitlist_vision_invites',
    'waitlist_delivery_events','waitlist_announcement_attempts']) assert.equal(f.count(table),0);
  const counts = () => f.sql.prepare('SELECT kind,status,total FROM waitlist_terminal_counts ORDER BY kind,status').all()
    .map(({kind,status,total}) => [kind,status,total]);
  assert.deepEqual(counts(),[['announcement','accepted',200],['announcement','reserved',5],['confirmation','accepted',205]]);
  await f.pass(finalTime);
  assert.deepEqual(counts(),[['announcement','accepted',200],['announcement','reserved',5],['confirmation','accepted',205]]);
});

test('scheduled failure is sanitized, reported as failure, and recovered at the next tick', async t => {
  const f = fixture(t);
  f.subject('private-synthetic-row');
  f.maxCalls = 3;
  const errors = [], outcomes = [];
  const oldError = console.error, oldLog = console.log, oldTime = Date.now;
  try {
    console.error = line => errors.push(JSON.parse(line));
    console.log = line => outcomes.push(JSON.parse(line));
    Date.now = () => start+8*day;
    await assert.rejects(worker.scheduled({}, f.env), { message: 'Waitlist maintenance failed' });
    assert.deepEqual(errors, [{ event: 'waitlist_maintenance', outcome: 'failed', startedAt: start+8*day }]);
    assert.equal(f.count('waitlist_contacts'),1);
    f.calls = 0;
    f.maxCalls = 50;
    Date.now = () => start+8*day+3600000;
    await worker.scheduled({}, f.env);
    assert.equal(outcomes[0].outcome,'completed');
    assert.equal(f.count('waitlist_contacts'),0);
  } finally { console.error = oldError; console.log = oldLog; Date.now = oldTime; }
});

test('sealed campaign with no subjects stays pending when orphan invite work remains', async t => {
  const f = fixture(t);
  for (let i=0; i<101; i++) f.invite('orphan-'+i,terminal+day);
  const first = await f.pass(terminal);
  assert.equal(first.finalized,true);
  assert.equal(first.drained,0);
  assert.equal(first.terminalComplete,false);
  assert.equal(first.backlog.sealedSubjectEvidence,true);
  assert.equal(f.count('waitlist_vision_invites'),1);
  assert.equal((await f.pass(terminal)).terminalComplete,true);
});

test('legacy subject without a contact loses identifying evidence and stays flagged for review', async t => {
  const f = fixture(t);
  f.subject('missing-contact',{ legacy: true, expiry: null });
  f.sql.exec('DELETE FROM waitlist_contacts');
  const result = await f.pass(start+7*day);
  assert.equal(result.erased,1);
  assert.equal(result.backlog.legacy,true);
  assert.equal(result.backlog.dueContacts,false);
  const row = f.sql.prepare('SELECT confirmation_message_id,revoke_hash FROM waitlist_subscribers').get();
  assert.equal(row.confirmation_message_id,null);
  assert.equal(row.revoke_hash,null);
});
