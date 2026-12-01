// Generated ONLY for isolated Notify Me MVP staging.
import pages from './staging/vision-03/pages.mjs';
const noVision = /(?:vision|handoff|ownership|exchange|redeem)/i;
const disabled = { WAITLIST_VISION_ENABLED: 'false', EMAIL_WAITLIST_HANDOFF_ENABLED: 'false' };
export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (noVision.test(path)) return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
    return pages.fetch(request, { ...env, ...disabled }, ctx);
  }
};
