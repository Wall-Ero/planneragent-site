// Generated ONLY for isolated Notify Me MVP staging.
import { maintain } from './lib/retention.mjs';
import pages from './staging/vision-03/pages.mjs';
const noVision = /(?:vision|handoff|ownership|exchange|redeem)/i;
const disabled = { WAITLIST_VISION_ENABLED: 'false', EMAIL_WAITLIST_HANDOFF_ENABLED: 'false' };
export default {
  async scheduled(_controller, env) {
    const startedAt = Date.now();
    try {
      const result = await maintain({
        WAITLIST_DB: env.WAITLIST_DB,
        WAITLIST_CAMPAIGN_END_AT: env.WAITLIST_CAMPAIGN_END_AT,
        WAITLIST_SUPPRESSION_HMAC_SECRET: env.WAITLIST_SUPPRESSION_HMAC_SECRET,
        WAITLIST_RATE_HMAC_SECRET: env.WAITLIST_RATE_HMAC_SECRET,
      }, startedAt);
      console.log(JSON.stringify({ event: 'waitlist_maintenance', outcome: result.pending ? 'pending' : 'completed',
        startedAt, ...result }));
    } catch {
      console.error(JSON.stringify({ event: 'waitlist_maintenance', outcome: 'failed', startedAt }));
      throw new Error('Waitlist maintenance failed');
    }
  },
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (noVision.test(path)) return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
    return pages.fetch(request, { ...env, ...disabled }, ctx);
  }
};
