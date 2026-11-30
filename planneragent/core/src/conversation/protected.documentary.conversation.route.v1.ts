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

function isInstant(value: string): boolean {
  return Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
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
    const { db, sources, requested_scope } = dependencies;
    const as_of = dependencies.now();
    if (!isInstant(as_of)) return reject("SERVICE_UNAVAILABLE", 503);
    const { sessions, principals } = new D1OperationalIdentityRepositories(db);
    const session = await sessions.find(session_id);
    if (!session || session.session_id !== session_id || session.lifecycle_state !== "ACTIVE" ||
        !session.external_authentication_identity_id || !isInstant(session.issued_at) || !isInstant(session.expires_at) ||
        session.issued_at > as_of || session.expires_at <= as_of) return reject("DENIED", 401);

    const repository = new D1ParticipationRepository(db);
    const runtime = new OrganizationalParticipationRuntime({
      sessions, principals,
      participation: {
        membershipsForPrincipal: id => repository.membershipsForPrincipal(id),
        membershipById: id => repository.membershipById(id),
        currentOwnerships: (id, at) => repository.currentOwnerships(id, at),
        rolePermissions: id => repository.rolePermissions(id),
        latestSelection: async id => {
          const selection = await repository.latestSelection(id);
          return selection && selection.session_id === id && isInstant(selection.selected_at) &&
            selection.selected_at <= as_of ? selection : null;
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
    if (!participation || participation.owning_tenant_id !== dependencies.tenant_id ||
        participation.selected_company_id !== dependencies.company_id) return reject("DENIED", 403);

    let admission: Admission | undefined;
    let reachedSource = false;
    const binding = await resolveDocumentaryAuthorityBindingV1(db, participation, { as_of, correlation_id, requested_scope }, {
      mode: sources.mode,
      async find(query) {
        reachedSource = true;
        const candidates = structuredClone(await sources.find(query));
        if (candidates.length === 1) admission = candidates[0];
        return candidates;
      },
    });
    if (!binding || !admission) return reachedSource ? reject("EVIDENCE_UNAVAILABLE", 404) : reject("DENIED", 403);
    if (intent === "CURRENT_STATUS") return response({
      ...envelope, outcome: "ABSTAINED", reason: "HISTORICAL_ONLY", current_next_step_candidate_id: null,
      text: "Lo stato attuale non è verificabile dalle sole evidenze storiche ammesse. Nessuna prossima attività candidata.",
    }, 200);

    const { entry } = await retrieveCanonicalDocumentaryEvidenceV1(admission.retention, binding.documentary_ref, {
      tenant_id: participation.owning_tenant_id, evaluation_scope: admission.evaluation_scope,
      retention_id: binding.retention_id, composition: null,
    });
    const original = await dependencies.readHistoricalBytes(binding);
    if (!original?.length || original.length > maxDocumentaryBytes) return reject("EVIDENCE_UNAVAILABLE", 404);
    const bytes = Uint8Array.from(original);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte =>
      byte.toString(16).padStart(2, "0")).join("");
    if (digest !== binding.expected_sha256) return reject("EVIDENCE_UNAVAILABLE", 404);
    const historicalText = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    if (!historicalText) return reject("EVIDENCE_UNAVAILABLE", 404);

    return response({
      ...envelope, outcome: "HISTORICAL_OBSERVATION", current_next_step_candidate_id: null,
      acquired_at: entry.documentary_acquired_at, provenance_refs: binding.provenance_refs,
      text: `Osservazione storica acquisita il ${entry.documentary_acquired_at}.\n${historicalText}\nProvenienza: ${binding.provenance_refs.join(", ")}.`,
    }, 200);
  } catch {
    return reject("SERVICE_UNAVAILABLE", 503);
  }
}
