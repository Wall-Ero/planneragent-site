(() => {
  const token = location.hash.slice(1); history.replaceState(null, '', location.pathname);
  const form = document.querySelector('form'), output = document.getElementById('result'), action = document.body.dataset.action;
  if (!/^[a-f0-9]{64}$/.test(token)) { output.textContent = 'Invalid link.'; form.hidden = true; return; }
  form.addEventListener('submit', async event => {
    event.preventDefault(); const button = form.querySelector('button'); button.disabled = true;
    try {
      const response = await fetch(`/api/waitlist/${action}`, { method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'},body:JSON.stringify({token}) });
      const value = await response.json(); output.textContent = value.message; if (response.ok) form.hidden = true;
    } catch { output.textContent = 'Please try again later.'; } finally { button.disabled = false; }
  });
})();
