const button = document.getElementById('copy-invitation');
const webLink = document.getElementById('join-web');
const status = document.getElementById('copy-status');
const [token, ...duplicates] = new URLSearchParams(window.location.search).getAll('token');
const [code, ...duplicateCodes] = new URLSearchParams(window.location.search).getAll('code');
const validToken = Boolean(token && duplicates.length === 0 && /^[A-Za-z0-9]{20,64}$/.test(token));
const validCode = Boolean(!token && code && duplicateCodes.length === 0 &&
  /^[A-Z0-9]{6,16}$/.test(code.toUpperCase().replace(/[\s-]+/g, '')));

if (validToken || validCode) {
  const webInvitation = new URL('https://finsyncji.web.app/split/join');
  webInvitation.searchParams.set(validToken ? 'token' : 'code', validToken ? token : code);
  webLink.href = webInvitation.href;
} else {
  status.textContent = 'This link is incomplete or invalid. Ask the sender to share the invitation again.';
}

if (validToken) {
  if (navigator.clipboard?.writeText) {
    const invitation = new URL('https://finsync-d4d73.firebaseapp.com/join');
    invitation.searchParams.set('token', token);
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(invitation.href);
        status.textContent = 'Invitation link copied.';
      } catch {
        status.textContent = 'Copy the full invitation link from your address bar.';
      }
    });
  }
}
