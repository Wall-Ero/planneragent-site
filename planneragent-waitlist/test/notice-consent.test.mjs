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
      WAITLIST_SEND_ENABLED: 'false', WAITLIST_VISION_ENABLED: 'false',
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
          return Response.json({ id: 'synthetic-' + mail.length });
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
