import { identifier } from "../operational-identity/contracts/identifiers.v1";
import { D1OperationalIdentityRepositories } from "../operational-identity/persistence";
import { D1ParticipationRepository } from "../operational-identity/participation/participation.persistence.d1";
import { ParticipationRuntimeError } from "../operational-identity/participation/participation.contracts.v1";
import { OrganizationalParticipationRuntime } from "../operational-identity/participation/participation.runtime.v1";
import { resolveDocumentaryAuthorityBindingV1 } from "../governance/organizational-authority/documentary.authority.binding.v1";
import { retrieveCanonicalDocumentaryEvidenceV1 } from "../reality/canonical.documentary.evidence.retention.v1";
import { parseAnonymousVisionConversationRequestV1 } from "./anonymous.vision.conversation.policy.v1";
import {
  PROTECTED_DOCUMENTARY_HEADER_V1, PROTECTED_DOCUMENTARY_KIND_V1, selectProtectedDocumentaryIntentV1,
  type ProtectedDocumentaryFailureV1, type ProtectedDocumentaryResponseV1,
} from "./protected.documentary.conversation.contracts.v1";

type Resolver = typeof resolveDocumentaryAuthorityBindingV1;
type DocumentaryBinding = NonNullable<Awaited<ReturnType<Resolver>>>;
type Admission = Awaited<ReturnType<Parameters<Resolver>[3]["find"]>>[number];

type ProtectedHistoricalDependenciesV1 = Readonly<{
  db: D1Database;
  now: () => string;
  tenant_id: string;
  company_id: string;
  requested_scope: Parameters<Resolver>[2]["requested_scope"];
  sources: Parameters<Resolver>[3];
  readHistoricalBytes: (binding: DocumentaryBinding) => Promise<Uint8Array | null>;
}>;

function protectedSessionId(request: Request) {
  const raw = request.headers.get("cookie") ?? "";
  const values = raw.split(";").map(part => part.trim()).filter(part => /^planneragent_session(?:\s*=|$)/u.test(part));
  if (values.length !== 1 || !values[0]!.startsWith("planneragent_session=")) return null;
  try {
    const value = decodeURIComponent(values[0]!.slice("planneragent_session=".length));
    return identifier("SessionId", value);
  } catch {
    return null;
  }
}

function isInstant(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

const maxDocumentaryBytes = 4096;

export async function conversationRequestBoundaryV1(
  request: Request,
  publicRoute: (request: Request) => Promise<Response>,
  dependencies?: ProtectedHistoricalDependenciesV1,
): Promise<Response> {
  const marked = request.headers.has(PROTECTED_DOCUMENTARY_HEADER_V1);
  let body: unknown;
  if (request.method === "POST") {
    try { body = await (marked ? request : request.clone()).json(); } catch { /* No valid body. */ }
  }
  const fields = body && typeof body === "object" ? body as Record<string, unknown> : undefined;
  const intent = selectProtectedDocumentaryIntentV1(fields?.message);
  if (!marked && !intent) return publicRoute(request);

  const request_id = typeof fields?.request_id === "string" && fields.request_id.trim() && fields.request_id.length <= 256
    ? fields.request_id : "unadmitted";
  const envelope = { version: 1, request_id, kind: PROTECTED_DOCUMENTARY_KIND_V1 } as const;
  const response = (value: ProtectedDocumentaryFailureV1 | ProtectedDocumentaryResponseV1, status: number) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const reject = (error: ProtectedDocumentaryFailureV1["error"], status: number) => response({ ...envelope, error }, status);

  const origin = request.headers.get("origin");
  if (request.method !== "POST" || !intent ||
      (marked && request.headers.get(PROTECTED_DOCUMENTARY_HEADER_V1) !== "1") ||
      !/^application\/json\s*(?:;|$)/i.test(request.headers.get("content-type") ?? "") ||
      (origin !== null && origin !== new URL(request.url).origin) ||
      !parseAnonymousVisionConversationRequestV1(body)) return reject("INVALID_REQUEST", 400);
  let correlation_id;
  try { correlation_id = identifier("CorrelationId", request_id); } catch { return reject("INVALID_REQUEST", 400); }
  const session_id = protectedSessionId(request);
  if (!session_id) return reject("DENIED", 401);
  if (!dependencies) return reject("SERVICE_UNAVAILABLE", 503);

  try {
    const { db, sources, tenant_id, company_id } = dependencies;
    const requested_scope = structuredClone(dependencies.requested_scope);
    const firstAsOf = dependencies.now();
    if (!isInstant(firstAsOf)) return reject("SERVICE_UNAVAILABLE", 503);
    const { sessions, principals } = new D1OperationalIdentityRepositories(db);
    const repository = new D1ParticipationRepository(db);

    function sessionIdentity(session: NonNullable<Awaited<ReturnType<typeof sessions.find>>>) {
      return JSON.stringify([session.session_id, session.principal_id, session.external_authentication_identity_id,
        session.issued_at, session.expires_at, session.assurance, session.revocation_reference]);
    }

    const resolve = async (as_of: string, expected?: Readonly<{
      session: string; participation: string; authority_proof_ref: string;
    }>) => {
      const session = await sessions.find(session_id);
      if (!session || session.session_id !== session_id || session.lifecycle_state !== "ACTIVE" ||
          !session.external_authentication_identity_id || !isInstant(session.issued_at) || !isInstant(session.expires_at) ||
          session.issued_at > as_of || session.expires_at <= as_of) return { denied: 401 } as const;
      const stableSession = sessionIdentity(session);
      if (expected && stableSession !== expected.session) return { denied: 403 } as const;

      let selected: Readonly<{ id: string; at: string }> | undefined;
      const runtime = new OrganizationalParticipationRuntime({
        sessions: {
          ...sessions,
          async find(id) {
            const current = await sessions.find(id);
            return current?.lifecycle_state === "ACTIVE" && sessionIdentity(current) === stableSession ? current : null;
          },
        },
        principals,
        participation: {
          membershipsForPrincipal: id => repository.membershipsForPrincipal(id),
          membershipById: id => repository.membershipById(id),
          currentOwnerships: (id, at) => repository.currentOwnerships(id, at),
          rolePermissions: id => repository.rolePermissions(id),
          latestSelection: async id => {
            const selection = await repository.latestSelection(id);
            if (!selection || selection.session_id !== id || !isInstant(selection.selected_at) ||
                selection.selected_at > as_of) return null;
            selected = { id: selection.company_selection_id, at: selection.selected_at };
            return selection;
          },
          select: async () => { throw new ParticipationRuntimeError("COMPANY_SELECTION_STALE"); },
          appendAudit: event => repository.appendAudit(event),
        },
        ids: {
          participationContextId: () => identifier("ParticipationContextId", crypto.randomUUID()),
          companySelectionId: () => crypto.randomUUID(),
          participationAuditEventId: () => crypto.randomUUID(),
        },
        now: () => as_of,
      }, { executing_component: "protected.documentary.conversation" });
      const participation = await runtime.resolve({
        version: 1, session_id, correlation_id, claimed_principal_id: session.principal_id, causal_references: [],
      }).catch(() => null);
      if (!participation || !selected || participation.owning_tenant_id !== tenant_id ||
          participation.selected_company_id !== company_id) return { denied: 403 } as const;
      // A new resolution has a fresh context ID and audit time. Neither identifies the authorized relationship.
      const stableParticipation = JSON.stringify([
        participation.session_id, participation.principal_id, participation.membership_id,
        participation.membership_state_version, participation.owning_tenant_id, participation.selected_company_id,
        participation.ownership_reference, participation.company_selection_reference, selected.id, selected.at,
      ]);
      if (expected && stableParticipation !== expected.participation) return { denied: 403 } as const;

      let admission: Admission | undefined;
      let reachedSource = false;
      const binding = await resolveDocumentaryAuthorityBindingV1(db, participation, {
        as_of, correlation_id, requested_scope, expected_authority_proof_ref: expected?.authority_proof_ref,
      }, {
        mode: sources.mode,
        async find(query) {
          reachedSource = true;
          const candidates = structuredClone(await sources.find(query));
          if (candidates.length === 1) admission = candidates[0];
          return candidates;
        },
      });
      if (!binding || !admission) return { denied: reachedSource ? 404 : 403 } as const;
      return { binding, admission, stableSession, stableParticipation } as const;
    };

    const initial = await resolve(firstAsOf);
    if ("denied" in initial) return reject(initial.denied === 404 ? "EVIDENCE_UNAVAILABLE" : "DENIED", initial.denied);
    const { admission, binding, stableSession, stableParticipation } = initial;
    const expected = {
      session: stableSession, participation: stableParticipation, authority_proof_ref: binding.authority_proof_ref,
    };
    let lastAsOf = firstAsOf;
    const revalidate = async () => {
      const as_of = dependencies.now();
      if (!isInstant(as_of) || as_of < lastAsOf) return false;
      lastAsOf = as_of;
      const current = await resolve(as_of, expected);
      if ("denied" in current) return false;
      // The OAG proof commits to the actor and its binding. The reverified retention ID
      // commits to the original cutoff, evaluation time, scope, digest and provenance.
      return current.binding.admission_ref === binding.admission_ref &&
        current.binding.documentary_ref === binding.documentary_ref &&
        current.binding.source_identity_ref === binding.source_identity_ref &&
        current.binding.source_snapshot_ref === binding.source_snapshot_ref &&
        current.binding.expected_sha256 === binding.expected_sha256 &&
        current.binding.retention_id === binding.retention_id;
    };
    if (intent === "CURRENT_STATUS") {
      if (!await revalidate()) return reject("DENIED", 403);
      return response({
        ...envelope, outcome: "ABSTAINED", reason: "HISTORICAL_ONLY", current_next_step_candidate_id: null,
        text: "Lo stato attuale non è verificabile dalle sole evidenze storiche ammesse. Nessuna prossima attività candidata.",
      }, 200);
    }

    const { entry } = await retrieveCanonicalDocumentaryEvidenceV1(admission.retention, binding.documentary_ref, {
      tenant_id, evaluation_scope: admission.evaluation_scope,
      retention_id: binding.retention_id, composition: null,
    });
    if (!await revalidate()) return reject("DENIED", 403);
    const original = await dependencies.readHistoricalBytes(binding);
    if (!original?.length || original.length > maxDocumentaryBytes) return reject("EVIDENCE_UNAVAILABLE", 404);
    const bytes = Uint8Array.from(original);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte =>
      byte.toString(16).padStart(2, "0")).join("");
    if (digest !== binding.expected_sha256) return reject("EVIDENCE_UNAVAILABLE", 404);
    const historicalText = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    if (!historicalText) return reject("EVIDENCE_UNAVAILABLE", 404);

    if (!await revalidate()) return reject("DENIED", 403);
    return response({
      ...envelope, outcome: "HISTORICAL_OBSERVATION", current_next_step_candidate_id: null,
      acquired_at: entry.documentary_acquired_at, provenance_refs: binding.provenance_refs,
      text: `Osservazione storica acquisita il ${entry.documentary_acquired_at}.\n${historicalText}\nProvenienza: ${binding.provenance_refs.join(", ")}.`,
    }, 200);
  } catch {
    return reject("SERVICE_UNAVAILABLE", 503);
  }
}
