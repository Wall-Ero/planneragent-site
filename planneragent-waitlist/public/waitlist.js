(() => {
  const form = document.getElementById('notify'), status = document.getElementById('waitlist-status'), button = form.querySelector('button');
  let widget, consentVersion, busy = false; button.disabled = true;
  const message = text => { status.textContent = text; };
  async function setup() {
    try {
      const response = await fetch('/api/waitlist/config', { credentials:'same-origin', cache:'no-store' });
      if (!response.ok) throw new Error();
      const config = await response.json(); consentVersion = config.consent_version;
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onerror = () => message('The security check could not load. Please try again later.');
      script.onload = () => { widget = turnstile.render('#waitlist-security', { sitekey:config.site_key, action:'waitlist',
        callback:() => { if (!busy) button.disabled = false; },
        'expired-callback':() => { button.disabled = true; },
        'error-callback':() => { button.disabled = true; message('Please complete the security check again.'); }
      }); }; document.head.append(script);
    } catch { message('Notifications are not available yet. Please try again later.'); }
  }
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy || !form.reportValidity() || widget === undefined) return;
    const challenge = turnstile.getResponse(widget); if (!challenge) return;
    busy = true; button.disabled = true;
    try {
      const fields = new FormData(form);
      const response = await fetch('/api/waitlist/subscribe', { method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email:fields.get('email'),consent:fields.get('consent')==='on',consent_version:consentVersion,website:fields.get('website'),turnstile:challenge}) });
      const value = await response.json(); message(value.message || 'Please try again later.'); if (response.ok) form.reset();
    } catch { message('The request could not be completed. Please try again later.'); }
    finally { busy = false; turnstile.reset(widget); }
  }); void setup();
})();
