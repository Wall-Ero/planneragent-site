(() => {
  const form = document.getElementById('notify'), status = document.getElementById('waitlist-status'), button = form.querySelector('button');
  const expectedConsentVersion = 'availability-v2';
  const consent = document.querySelector('input[name=consent][form=notify]');
  let widget, busy = false, reloadRequired = false; button.disabled = true;
  const message = text => { status.textContent = text; };
  function requireCurrentNotice() {
    reloadRequired = true;
    if (consent) consent.checked = false;
    button.disabled = true;
    message('Reload this page, read the current privacy information, and give your consent again.');
  }
  async function setup() {
    if (consent?.dataset.consentVersion !== expectedConsentVersion) return requireCurrentNotice();
    try {
      const response = await fetch('/api/waitlist/config', { credentials:'same-origin', cache:'no-store' });
      if (!response.ok) throw new Error();
      const config = await response.json();
      if (config.notice_consent_version !== expectedConsentVersion) return requireCurrentNotice();
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onerror = () => message('The security check could not load. Please try again later.');
      script.onload = () => { widget = turnstile.render('#waitlist-security', { sitekey:config.site_key, action:'waitlist',
        callback:() => { if (!busy && !reloadRequired) button.disabled = false; },
        'expired-callback':() => { button.disabled = true; },
        'error-callback':() => { button.disabled = true; if (!reloadRequired) message('Please complete the security check again.'); }
      }); }; document.head.append(script);
    } catch { message('Notifications are not available yet. Please try again later.'); }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (reloadRequired || busy || !form.reportValidity() || widget === undefined) return;
    const challenge = turnstile.getResponse(widget); if (!challenge) return;
    busy = true; button.disabled = true;
    try {
      const fields = new FormData(form);
      const response = await fetch('/api/waitlist/subscribe', { method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email:fields.get('email'),consent:fields.get('consent')==='on',consent_version:expectedConsentVersion,website:fields.get('website'),turnstile:challenge}) });
      const value = await response.json();
      if (response.status === 409 && value.code === 'CONSENT_VERSION_MISMATCH') return requireCurrentNotice();
      message(value.message || 'Please try again later.'); if (response.ok) form.reset();
    } catch { message('The request could not be completed. Please try again later.'); }
    finally { busy = false; turnstile.reset(widget); }
  }); void setup();
})();
