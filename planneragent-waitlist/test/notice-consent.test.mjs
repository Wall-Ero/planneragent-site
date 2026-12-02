import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { handle } from '../lib/runtime.mjs';
import { maintain } from '../lib/retention.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');
const copy = html => html.replace(/<[^>]+>/g, '').trim();
const v2 = 'availability-v2';
const day = 86400000;
const origin = 'https://waitlist.example.test';

test('approved notice, voluntary unchecked consent, local font and links', () => {
  const notice = read('public/privacy.html');
  const landing = read('public/index.html');
  const body = [...notice.matchAll(/<(h[12]|p)>(.*?)<\/\1>/g)].map(match => copy(match[2])).join('\n\n');
  assert.equal(digest(body), 'fc37c16c2931f1cdbdd772050a24c36cc2b55205c9d0309d126c264c5e3f0c1d');
  assert.match(notice, /href="mailto:info@planneragent\.ai"/);
  assert.match(notice, /href="https:\/\/www\.garanteprivacy\.it\/"/);
  const [, checkbox, label] = landing.match(/<label>(<input[^>]+name="consent"[^>]+>)(.*?)<\/label>/);
  assert.equal(digest(copy(label)), '47fe3aee11130e3d9e25ee4e0ce1413fb56dce4c7c0ed19f5ebf40f38a87173d');
  assert.doesNotMatch(checkbox, /\bchecked\b/);
  assert.match(checkbox, /data-consent-version="availability-v2" required/);
  assert.match(label, /href="\/privacy\.html\?v=availability-v2"/);
  assert.match(landing, /\/fonts\/sora-600-landing\.woff2/);
  assert.doesNotMatch(landing, /fonts\.(?:googleapis|gstatic)\.com/);
});

function client({ pageVersion = v2, serverVersion = v2, mismatch = false } = {}) {
  const button = {};
  const consent = { checked: true, dataset: { consentVersion: pageVersion } };
  const status = {};
  const requests = [];
  let submit, callbacks;
  const form = { querySelector: () => button, reportValidity: () => true, reset() {},
    addEventListener: (_name, listener) => { submit = listener; } };
  const document = {
    getElementById: id => id === 'notify' ? form : status,
    querySelector: () => consent,
    createElement: () => ({}),
    head: { append: script => script.onload() },
  };
  runInNewContext(read('public/waitlist.js'), {
    document, FormData: class { get(key) { return key === 'consent' ? 'on' : ''; } },
    turnstile: { render: (_selector, options) => { callbacks = options; return 1; },
      getResponse: () => 'synthetic', reset: () => callbacks.callback() },
    fetch: async (url, options) => {
      requests.push([url, options]);
      return url.endsWith('/config')
        ? Response.json({ notice_consent_version: serverVersion })
        : Response.json(mismatch ? { code: 'CONSENT_VERSION_MISMATCH' } : {},
          { status: mismatch ? 409 : 202 });
    },
  });
  return { button, consent, status, requests,
    ready: async () => { await new Promise(resolve => setImmediate(resolve)); callbacks?.callback(); },
    submit: () => submit({ preventDefault() {} }) };
}

test('client pins displayed version and locks until reload on a mismatch', async () => {
  for (const options of [{ pageVersion: 'availability-v1' }, { serverVersion: 'availability-v1' }, { mismatch: true }]) {
    const page = client(options);
    await page.ready();
    await page.submit();
    assert.equal(page.button.disabled, true);
    assert.equal(page.consent.checked, false);
    assert.match(page.status.textContent, /Reload this page/);
    const count = page.requests.length;
    await page.submit();
    assert.equal(page.requests.length, count);
    assert.equal(page.requests.some(([url]) => url.endsWith('/subscribe')), options.mismatch ?? false);
  }
  const page = client();
  await page.ready();
  await page.submit();
  assert.equal(JSON.parse(page.requests[1][1].body).consent_version, v2);
});

function database() {
  const sql = new DatabaseSync(':memory:');
  for (const file of ['0001_waitlist.sql', '0002_retention.sql', '0003_vision_handoff.sql']) {
    sql.exec(read('migrations/' + file));
  }
  function statement(query, values = []) {
    const prepared = sql.prepare(query);
    return {
      bind: (...args) => statement(query, args),
      first: () => prepared.get(...values),
      all: () => ({ results: prepared.all(...values) }),
      run: () => ({ success: true, meta: { changes: prepared.run(...values).changes } }),
    };
  }
  return { sql, binding: { prepare: statement, batch(statements) {
    sql.exec('BEGIN');
    try {
      const results = statements.map(item => item.run());
      sql.exec('COMMIT');
      return results;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  } } };
}

test('offline runtime binding, renewal and campaign regressions with synthetic SQLite', async () => {
  const { sql, binding } = database();
  try {
    let now = Date.parse('2028-09-10T12:00:00Z');
    const start = now;
    const end = '2028-09-30T22:00:00.000Z';
    const env = {
      WAITLIST_DB: binding, WAITLIST_PUBLIC_ORIGIN: origin, WAITLIST_CAMPAIGN_END_AT: end,
      WAITLIST_RATE_HMAC_SECRET: 'r'.repeat(32), WAITLIST_SUPPRESSION_HMAC_SECRET: 's'.repeat(32),
      WAITLIST_ADMIN_TOKEN: 'a'.repeat(32), WAITLIST_RESEND_API_KEY: 'synthetic',
      WAITLIST_FROM: 'sender@example.test', WAITLIST_TURNSTILE_SECRET: 'synthetic',
      WAITLIST_TURNSTILE_SITE_KEY: 'synthetic', WAITLIST_PRIVACY_READY: 'true',
      WAITLIST_CONFIRMATION_SEND_ENABLED: 'true', WAITLIST_SEND_ENABLED: 'false', WAITLIST_VISION_ENABLED: 'false',
      WAITLIST_AVAILABILITY_URL: origin,
    };
    const mail = [];
    let checks = 0;
    let ip = 0;
    function call(action, body) {
      const headers = { origin, 'content-type': 'application/json',
        'CF-Connecting-IP': '192.0.2.' + ++ip, authorization: 'Bearer ' + env.WAITLIST_ADMIN_TOKEN };
      return handle(new Request(origin + '/api/waitlist/' + action, body === undefined ? undefined
        : { method: 'POST', headers, body: JSON.stringify(body) }), env, {
        now: () => now,
        fetch: async (url, options) => {
          if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
            checks++;
            return Response.json({ success: true, hostname: 'waitlist.example.test', action: 'waitlist' });
          }
          assert.equal(url, 'https://api.resend.com/emails');
          mail.push({ ...JSON.parse(options.body), key: options.headers['Idempotency-Key'] });
          return Response.json({ id: '00000000-0000-4000-8000-' + String(mail.length).padStart(12, '0') });
        },
      });
    }
    const form = { email: 'person@example.test', consent: true, consent_version: v2, turnstile: 'synthetic' };
    const subscribe = changes => call('subscribe', { ...form, ...changes });
    const row = () => sql.prepare('SELECT * FROM waitlist_subscribers').get();
    const config = await (await call('config')).json();
    assert.equal(config.notice_consent_version, v2);
    assert.equal(config.consent_version, undefined);
    assert.equal((await subscribe({ consent: undefined })).status, 400);
    for (const version of ['availability-v1', undefined]) {
      const rejected = await subscribe({ consent_version: version });
      assert.equal(rejected.status, 409);
      assert.equal((await rejected.json()).code, 'CONSENT_VERSION_MISMATCH');
    }
    assert.equal(row(), undefined);
    assert.equal(checks, 0);
    assert.equal(mail.length, 0);
    assert.equal((await subscribe()).status, 202);
    const submitted = row();
    assert.equal(submitted.consent_version, v2);
    assert.equal(submitted.consent_at, start);
    assert.equal(submitted.contact_expires_at, start + 7 * day);
    assert.equal(submitted.suppression_hmac, createHmac('sha256', env.WAITLIST_SUPPRESSION_HMAC_SECRET)
      .update(JSON.stringify(['availability-v1', form.email])).digest('hex'));
    assert.equal(sql.prepare('SELECT end_at FROM waitlist_campaign').get().end_at, Date.parse(end));

    sql.prepare("UPDATE waitlist_subscribers SET consent_version='availability-v1'").run();
    await call('config');
    await subscribe();
    assert.equal(row().consent_version, 'availability-v1');
    assert.equal(row().consent_at, start);
    now += day + 1;
    await subscribe({ consent: false });
    await subscribe({ consent_version: 'availability-v1' });
    assert.equal(row().consent_version, 'availability-v1');
    assert.equal(row().consent_at, start);
    const messages = mail.length;
    assert.equal((await subscribe()).status, 202);
    assert.equal(mail.length, messages + 1);
    assert.equal(row().id, submitted.id);
    assert.equal(row().suppression_hmac, submitted.suppression_hmac);
    assert.equal(row().consent_version, v2);
    assert.equal(row().consent_at, now);
    assert.equal(row().contact_expires_at, submitted.contact_expires_at);

    const confirmation = mail.at(-1).text.match(/confirm\.html#([a-f0-9]{64})/)[1];
    assert.equal((await call('confirm', { token: confirmation })).status, 200);
    assert.equal(row().contact_expires_at, Date.parse(end) + 30 * day);
    assert.equal((await call('admin/announce', { subscriber_id: submitted.id })).status, 503);
    env.WAITLIST_CONFIRMATION_SEND_ENABLED = 'false';
    env.WAITLIST_SEND_ENABLED = 'true'; // Synthetic request only.
    assert.equal((await call('admin/announce', { subscriber_id: submitted.id })).status, 202);
    assert.equal(row().contact_expires_at, now + 30 * day);
    assert.equal(mail.at(-1).key, 'waitlist-availability-v1-' + submitted.id);
    assert.equal((await call('admin/announce', { subscriber_id: submitted.id })).status, 409);
    assert.equal(sql.prepare('SELECT campaign FROM waitlist_announcement_attempts').get().campaign, 'availability-v1');
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM waitlist_vision_invites').get().n, 0);

    const revoke = mail.at(-1).text.match(/revoke\.html#([a-f0-9]{64})/)[1];
    now += day;
    assert.equal((await call('revoke', { token: revoke })).status, 200);
    assert.equal(row().revoked_at, now);
    assert.equal(row().contact_expires_at, now - day + 30 * day);
    assert.equal((await call('admin/close', {})).status, 200);
    assert.equal(sql.prepare('SELECT closed_at FROM waitlist_campaign').get().closed_at, now);
    assert.equal((await call('config')).status, 503);
    assert.equal((await subscribe()).status, 503);
    await maintain(env, now + 30 * day);
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM waitlist_contacts').get().n, 0);
  } finally { sql.close(); }
});

const providerId = '00000000-0000-4000-8000-000000000001';
const fixtureEnd = '2028-09-30T22:00:00.000Z';
const approvedForm = { email: 'person@example.test', consent: true, consent_version: v2, turnstile: 'synthetic' };

async function hardeningFixture(t) {
  const { sql, binding } = database();
  t.after(() => sql.close());
  const fixture = { now: Date.parse('2028-09-10T12:00:00Z'), sends: [], afterReservation: null, response: null };
  const env = fixture.env = {
    WAITLIST_DB: { ...binding, async batch(items) {
      const results = binding.batch(items);
      if (items.some(item => item.reservesAnnouncement) && results[0].meta.changes === 1) {
        await fixture.afterReservation?.();
      }
      return results;
    }, prepare(query) {
      const item = binding.prepare(query);
      if (query.startsWith('INSERT INTO waitlist_announcement_attempts')) {
        const bind = item.bind;
        item.bind = (...args) => ({ ...bind(...args), reservesAnnouncement: true });
      }
      return item;
    } },
    WAITLIST_CAMPAIGN_END_AT: fixtureEnd, WAITLIST_PUBLIC_ORIGIN: origin,
    WAITLIST_RATE_HMAC_SECRET: 'r'.repeat(32), WAITLIST_SUPPRESSION_HMAC_SECRET: 's'.repeat(32),
    WAITLIST_ADMIN_TOKEN: 'a'.repeat(32), WAITLIST_RESEND_API_KEY: 'synthetic',
    WAITLIST_FROM: 'sender@example.test', WAITLIST_TURNSTILE_SECRET: 'synthetic',
    WAITLIST_TURNSTILE_SITE_KEY: 'synthetic', WAITLIST_PRIVACY_READY: 'true',
    WAITLIST_CONFIRMATION_SEND_ENABLED: 'true', WAITLIST_SEND_ENABLED: 'false',
    WAITLIST_VISION_ENABLED: 'false', WAITLIST_AVAILABILITY_URL: origin,
  };
  let ip = 0;
  fixture.call = (action, data) => handle(new Request(origin + '/api/waitlist/' + action, data === undefined ? undefined : {
    method: 'POST', headers: { origin, 'content-type': 'application/json',
      authorization: 'Bearer ' + env.WAITLIST_ADMIN_TOKEN, 'CF-Connecting-IP': '192.0.2.' + ++ip },
    body: JSON.stringify(data),
  }), env, { now: () => fixture.now, fetch: async (url, options) => {
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      return Response.json({ success: true, hostname: 'waitlist.example.test', action: 'waitlist' });
    }
    assert.equal(url, 'https://api.resend.com/emails');
    const message = JSON.parse(options.body);
    fixture.sends.push(message);
    if (fixture.response) return fixture.response(message);
    return Response.json({ id: providerId });
  } });
  fixture.sql = sql;
  fixture.subscriber = () => sql.prepare('SELECT * FROM waitlist_subscribers').get();
  fixture.attempt = () => sql.prepare('SELECT * FROM waitlist_announcement_attempts').get();
  fixture.confirm = async () => {
    assert.equal((await fixture.call('subscribe', approvedForm)).status, 202);
    const token = fixture.sends.at(-1).text.match(/confirm\.html#([a-f0-9]{64})/)[1];
    assert.equal((await fixture.call('confirm', { token })).status, 200);
    fixture.id = fixture.subscriber().id;
    env.WAITLIST_CONFIRMATION_SEND_ENABLED = 'false';
    env.WAITLIST_SEND_ENABLED = 'true';
  };
  fixture.announce = () => fixture.call('admin/announce', { subscriber_id: fixture.id });
  fixture.reconcile = (status, evidence_reason, extra = {}) => fixture.call('admin/reconcile', {
    subscriber_id: fixture.id, status, evidence_reason, ...extra,
  });
  return fixture;
}

test('announcement denies invalid durable state and the exact deadline boundary', async t => {
  for (const [label, invalidate] of [
    ['unconfirmed', f => f.sql.exec('UPDATE waitlist_subscribers SET confirmed_at=NULL')],
    ['withdrawn', f => f.sql.exec('UPDATE waitlist_subscribers SET revoked_at=1')],
    ['erased', f => f.sql.exec('UPDATE waitlist_subscribers SET erased_at=1')],
    ['no contact', f => f.sql.exec('DELETE FROM waitlist_contacts')],
    ['null expiry', f => f.sql.exec('UPDATE waitlist_subscribers SET contact_expires_at=NULL')],
    ['expired contact', f => f.sql.prepare('UPDATE waitlist_subscribers SET contact_expires_at=?').run(f.now-1)],
    ['contact boundary', f => f.sql.prepare('UPDATE waitlist_subscribers SET contact_expires_at=?').run(f.now)],
    ['campaign boundary', f => { f.now = Date.parse(fixtureEnd); }],
    ['expired campaign', f => { f.now = Date.parse(fixtureEnd) + 1; }],
    ['closed', f => f.sql.prepare('UPDATE waitlist_campaign SET closed_at=?').run(f.now)],
    ['finalized', f => f.sql.prepare('UPDATE waitlist_campaign SET finalized_at=?').run(f.now)],
  ]) {
    await t.test(label, async sub => {
      const f = await hardeningFixture(sub);
      await f.confirm();
      invalidate(f);
      assert.equal((await f.announce()).status, 409);
      assert.equal(f.attempt(), undefined);
      assert.equal(f.sends.length, 1);
    });
  }
});

test('reservation cannot dispatch after concurrent withdrawal, closure, erasure or clock advance', async t => {
  for (const [label, invalidate] of [
    ['withdrawal', async f => {
      const token = f.sends[0].text.match(/revoke\.html#([a-f0-9]{64})/)[1];
      assert.equal((await f.call('revoke', { token })).status, 200);
    }],
    ['closure', async f => { assert.equal((await f.call('admin/close', {})).status, 200); }],
    ['erasure', async f => {
      f.sql.prepare('UPDATE waitlist_subscribers SET contact_expires_at=?').run(f.now);
      await maintain(f.env, f.now);
    }],
    ['deadline', f => { f.now = Date.parse(fixtureEnd); }],
  ]) {
    await t.test(label, async sub => {
      const f = await hardeningFixture(sub);
      await f.confirm();
      f.afterReservation = () => invalidate(f);
      assert.equal((await f.announce()).status, 409);
      assert.equal(f.attempt().status, 'cancelled');
      assert.equal(f.subscriber().announcement_revoke_hash, null);
      assert.equal(f.sends.length, 1);
      assert.equal((await f.announce()).status, 409);
    });
  }
});

test('late confirmation cannot restore provider data after expiry, erasure, or finalization', async t => {
  for (const state of ['expired', 'erased', 'finalized']) {
    await t.test(state, async sub => {
      const f = await hardeningFixture(sub);
      f.response = async () => {
        if (state === 'expired') f.now += 7 * day;
        if (state === 'erased') await maintain(f.env, f.now += 7 * day);
        if (state === 'finalized') {
          f.now = Date.parse(fixtureEnd) + 30 * day;
          await maintain(f.env, f.now);
        }
        return Response.json({ id: providerId });
      };
      assert.equal((await f.call('subscribe', approvedForm)).status, 202);
      assert.equal(f.subscriber()?.confirmation_message_id ?? null, null);
      assert.equal(f.sql.prepare("SELECT count(*) AS n FROM waitlist_delivery_events WHERE provider_message_id IS NOT NULL").get().n, 0);
      if (state === 'finalized') {
        assert.equal(f.subscriber(), undefined);
        assert.equal(f.sql.prepare("SELECT total FROM waitlist_terminal_counts WHERE kind='confirmation' AND status='reserved'").get().total, 1);
      }
    });
  }
});

test('late announcement cannot restore data after expiry, erasure or finalization', async t => {
  for (const state of ['expired', 'erased', 'finalized']) {
    await t.test(state, async sub => {
      const f = await hardeningFixture(sub);
      await f.confirm();
      f.response = async () => {
        if (state === 'expired') f.now += 30 * day;
        if (state === 'erased') await maintain(f.env, f.now += 30 * day);
        if (state === 'finalized') {
          f.now = Date.parse(fixtureEnd) + 30 * day;
          await maintain(f.env, f.now);
        }
        return Response.json({ id: providerId });
      };
      const result = await f.announce();
      assert.equal(result.status, 202);
      assert.equal((await result.json()).status, 'unrecorded');
      assert.equal(f.attempt()?.provider_message_id ?? null, null);
      assert.equal(f.sql.prepare("SELECT count(*) AS n FROM waitlist_delivery_events WHERE kind='announcement' AND provider_message_id IS NOT NULL").get().n, 0);
      if (state === 'finalized') {
        assert.equal(f.attempt(), undefined);
        assert.equal(f.sql.prepare("SELECT total FROM waitlist_terminal_counts WHERE kind='announcement' AND status='reserved'").get().total, 1);
      }
      assert.equal((await f.announce()).status, 409);
      assert.equal(f.sends.length, 2);
    });
  }
});

test('structured reconciliation prevails over a delayed response and rejects unsafe transitions', async t => {
  const f = await hardeningFixture(t);
  await f.confirm();
  f.response = async () => {
    assert.equal((await f.reconcile('accepted', 'provider_accepted', { note: 'person@example.test' })).status, 400);
    assert.equal((await f.reconcile('accepted', 'person@example.test')).status, 400);
    assert.equal((await f.reconcile('accepted', 'provider_accepted', { provider_message_id: 'person@example.test' })).status, 400);
    assert.equal((await f.reconcile('accepted', 'provider_delivered')).status, 400);
    assert.equal((await f.reconcile('accepted', 'provider_accepted', { provider_message_id: providerId })).status, 200);
    assert.equal((await f.reconcile('unknown', 'outcome_unverified')).status, 409);
    assert.equal((await f.reconcile('delivered', 'provider_delivered', { provider_message_id: crypto.randomUUID() })).status, 409);
    const results = await Promise.all([f.reconcile('delivered', 'provider_delivered'), f.reconcile('delivered', 'provider_delivered')]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    return new Response(null, { status: 500 });
  };
  const response = await f.announce();
  assert.equal((await response.json()).status, 'unrecorded');
  assert.equal(f.attempt().status, 'delivered');
  assert.equal(f.attempt().provider_message_id, providerId);
  assert.deepEqual(f.sql.prepare("SELECT note FROM waitlist_delivery_events WHERE kind='reconciliation' ORDER BY rowid").all().map(row => row.note),
    ['provider_accepted', 'provider_delivered']);
  assert.equal(f.sql.prepare('SELECT count(*) AS n FROM waitlist_contacts').get().n, 0);
  assert.equal((await f.announce()).status, 409);
});

test('ambiguous and malformed provider results retain the unique attempt without retry', async t => {
  for (const [label, reply] of [
    ['timeout', () => { throw new Error('synthetic timeout'); }],
    ['5xx', () => new Response(null, { status: 503 })],
    ['malformed reference', () => Response.json({ id: 'person@example.test' })],
  ]) {
    await t.test(label, async sub => {
      const f = await hardeningFixture(sub);
      await f.confirm();
      f.response = reply;
      assert.equal((await (await f.announce()).json()).status, 'unknown');
      assert.equal(f.attempt().provider_message_id, null);
      assert.equal((await f.announce()).status, 409);
      assert.equal(f.sends.length, 2);
    });
  }
});

test('email flags fail closed and withdrawal remains independent', async t => {
  for (const [privacy, confirmation, announcement] of [
    [undefined, 'true', 'true'], ['false', 'true', 'true'],
    ['true', undefined, undefined], ['true', undefined, 'true'], ['true', 'false', 'false'],
  ]) {
    await t.test(String([privacy, confirmation, announcement]), async sub => {
      const f = await hardeningFixture(sub);
      await f.confirm();
      Object.assign(f.env, { WAITLIST_PRIVACY_READY: privacy, WAITLIST_CONFIRMATION_SEND_ENABLED: confirmation,
        WAITLIST_SEND_ENABLED: announcement });
      assert.equal((await f.call('config')).status, 503);
      assert.equal((await f.call('subscribe', approvedForm)).status, 503);
      assert.equal((await f.announce()).status, 503);
      const token = f.sends[0].text.match(/revoke\.html#([a-f0-9]{64})/)[1];
      assert.equal((await f.call('revoke', { token })).status, 200);
      assert.equal(f.sends.length, 1);
    });
  }
  const f = await hardeningFixture(t);
  await f.confirm();
  f.env.WAITLIST_CONFIRMATION_SEND_ENABLED = 'true';
  assert.equal((await f.announce()).status, 503);
  f.env.WAITLIST_CONFIRMATION_SEND_ENABLED = 'false';
  assert.equal((await f.call('config')).status, 503);
  assert.equal((await f.announce()).status, 202);
});

test('concurrent announcements share one reservation and one provider call', async t => {
  const f = await hardeningFixture(t);
  await f.confirm();
  const results = await Promise.all([f.announce(), f.announce()]);
  assert.deepEqual(results.map(r => r.status).sort(), [202, 409]);
  assert.equal(f.sends.length, 2);
  assert.equal(f.attempt().status, 'accepted');
  const terminal = Date.parse(fixtureEnd) + 30 * day;
  await maintain(f.env, terminal);
  assert.equal(f.sql.prepare("SELECT total FROM waitlist_terminal_counts WHERE kind='announcement' AND status='accepted'").get().total, 1);
});
