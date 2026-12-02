// src/worker.ts
// ============================================
// EDGE WORKER — Constitutional Gateway v4
// Canonical Snapshot · Source of Truth
// ============================================

import { initializeProductionErpConnector } from "./connectors";
import { parseEdgeRequestV2, normalizeDomain } from "./sandbox/apiBoundary.v2";
import { evaluateSandboxV2 } from "./sandbox/orchestrator.v2";
import { validateOagAndBuildProof } from "./governance/oag/validateOag";
import { signSnapshotV1, verifySnapshotV1 } from "./governance/snapshot/snapshot";

import { healthRoute } from "./system/health.route";
import { getSystemRegistry } from "./industrial/system.registry";
import { sendTwilioNotification } from "./notifications/twilio.hook";
import { runGovernanceScheduler } from "./scheduler/scheduler.runtime";
import type { GovernanceSchedulerInput } from "./scheduler/scheduler.types";
import { resolveLegalState } from "./governance/legal/legalState";
import { onboardingRoutes } from "./onboarding/routes.onboarding";

import type { Env } from "./types/env";
import { trustSovereigntyReadinessResponse } from "./cryptography/release/trust.sovereignty.readiness.route";
import { documentaryStagingDependenciesV1, isDocumentaryStagingV1 } from "./conversation/protected.documentary.staging.v1";
import { conversationRequestBoundaryV1 } from "./conversation/protected.documentary.conversation.route.v1";
import { anonymousVisionConversationRouteV1 } from "./conversation/anonymous.vision.conversation.route.v1";
import { emailOwnershipRouteV1 } from "./operational-identity/email/email.ownership.route.v1";
import { emailResendRelayRouteV1 } from "./operational-identity/email/email.resend.relay.route.v1";
import { emailSessionRouteV1 } from "./operational-identity/email/email.session.route.v1";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(req.url);

      if (isDocumentaryStagingV1(env)) {
        if (url.pathname === "/conversation") {
          return conversationRequestBoundaryV1(req, async () => new Response(null, {
            status: 404, headers: { "cache-control": "no-store" },
          }), documentaryStagingDependenciesV1(env));
        }
        if (url.pathname === "/identity/session" || url.pathname === "/identity/logout") {
          return emailSessionRouteV1(req, env);
        }
        return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
      }

      if (url.pathname === "/conversation") {
        return conversationRequestBoundaryV1(req, publicRequest =>
          anonymousVisionConversationRouteV1(publicRequest, env, ctx ? { wait_until: task => ctx.waitUntil(task) } : {}));
      }
      if (url.pathname === "/identity/email/challenge" || url.pathname === "/identity/email/verify") {
        return emailOwnershipRouteV1(req, env);
      }
      if (url.pathname === "/identity/session" || url.pathname === "/identity/logout") {
        return emailSessionRouteV1(req, env);
      }
      if (url.pathname === "/internal/email/relay") {
        return emailResendRelayRouteV1(req, env);
      }

      initializeProductionErpConnector(env);

      // --------------------------------------------
      // SYSTEM ROUTES (NO SNAPSHOT)
      // --------------------------------------------
      if (req.method === "GET" && url.pathname === "/system/health") {
        return healthRoute(req, env);
      }

      if (req.method === "GET" && url.pathname === "/system/industrial/registry") {
        const registry = await getSystemRegistry();
        return json({ ok: true, registry });
      }

      if (req.method === "GET" && url.pathname === "/system/connectors") {
        const registry = await getSystemRegistry();
        return json({ ok: true, connectors: registry.connectors });
      }

      if (
        req.method === "GET" &&
        url.pathname === "/system/trust-sovereignty/readiness"
      ) {
        return trustSovereigntyReadinessResponse(env);
      }

      // --------------------------------------------
      // ONBOARDING ROUTES (PUBLIC)
      // --------------------------------------------
      if (url.pathname.startsWith("/onboarding")) {
        const subPath = url.pathname.replace("/onboarding", "") || "/";
        const onboardingUrl = new URL(req.url);
        onboardingUrl.pathname = subPath;

        const onboardingReq = new Request(onboardingUrl.toString(), req);
        return onboardingRoutes.fetch(onboardingReq, env);
      }

      // --------------------------------------------
      // SANDBOX GATEWAY — POST ONLY
      // --------------------------------------------
      if (req.method !== "POST") {
        return json({ ok: false, reason: "METHOD_NOT_ALLOWED" }, 405);
      }

 const raw = await req.json() as any;

console.log(
  "CLIENT_SNAPSHOT_SIGNATURE",
  raw.snapshot?.signature
);
      const parsed = parseEdgeRequestV2(raw);

      

      // --------------------------------------------
      // OAG VALIDATION
      // --------------------------------------------
      const oag = await validateOagAndBuildProof({
        company_id: parsed.company_id,
        actor_id: parsed.actor_id,
        plan: parsed.plan,
        intent: parsed.intent as any,
        domain: normalizeDomain(parsed.domain),
      });

      if (!oag.ok) {
        return json({ ok: false, reason: oag.reason }, 403);
      }

      // --------------------------------------------
      // LEGAL STATE
      // --------------------------------------------
      const legal_state = resolveLegalState(env.LEGAL_STATE);

      // --------------------------------------------
      // SNAPSHOT BUILD (🔥 CANONICAL FIX)
      // --------------------------------------------
      const snapshotUnsigned = {
        v: 1 as const,
        company_id: parsed.company_id,
        request_id: parsed.request_id,
        plan: parsed.plan,
        intent: parsed.intent as any,
        domain: normalizeDomain(parsed.domain),
        actor_id: parsed.actor_id,
        legal_state,
        oag_proof: oag.proof,

        // 🔥 QUI PASSA IL BEHAVIOR
        behavior_override: parsed.behavior_override,

        budget: {
          budget_remaining_eur: 0,
          reset_at: new Date().toISOString(),
        },

        governance_flags: {
          sovereignty: "paid" as const,
        },

        issued_at: new Date().toISOString(),
      };

      // --------------------------------------------
      // SIGN + VERIFY SNAPSHOT
      // --------------------------------------------
      const snapshot = await signSnapshotV1(
  env.SNAPSHOT_HMAC_SECRET,
  snapshotUnsigned
);
      const valid = await verifySnapshotV1(
        env.SNAPSHOT_HMAC_SECRET,
        snapshot
      );

      if (!valid) {
        return json({ ok: false, reason: "SNAPSHOT_SIGNATURE_INVALID" }, 401);
      }

      // --------------------------------------------
      // CORE EXECUTION
      // --------------------------------------------

      
   const response = await evaluateSandboxV2(
  {
    ...parsed,
    domain: normalizeDomain(parsed.domain),
    snapshot,
  },
  env
);

      return json(response);

    } catch (err: any) {
      return json(
        { ok: false, reason: err?.message ?? "EDGE_FAILURE" },
        400
      );
    }
  },

  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    if (isDocumentaryStagingV1(env)) return;
    const input: GovernanceSchedulerInput = {
      now_iso: new Date().toISOString(),
      srl_decision_input: {
        cash_available_eur: 0,
        active_junior_accounts: 0,
        junior_continuity_months: 0,
        has_real_usage: false,
        operational_friction_high: false,
        governs_real_systems: false,
        orchestrates_external_ai: false,
        used_in_decisional_contexts: false,
        founder_wants_institution: false,
      },
    };

    ctx.waitUntil(
      runGovernanceScheduler(input).then(async (res) => {
        if (res.action === "OPEN_SRL_TRIGGERED") {
          await sendTwilioNotification(env, {
            to: "+393932170828",
            message:
              "PlannerAgent governance: tutte le condizioni sono soddisfatte. È il momento di aprire la SRL.",
          });
        }
      })
    );
  },
};
