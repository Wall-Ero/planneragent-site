import { createHash } from "node:crypto";
import type {
  AuthorizationDecisionId, BrandedIdentifier, CompanyId, CorrelationId, MembershipId,
  ParticipationContextId, PolicyVersionId, PrincipalId, SessionId, TenantId,
} from "../contracts/identifiers.v1";

export const DOCUMENTARY_CAPABILITY_V1 = "INTRODUCE_DOCUMENTARY_EVIDENCE" as const;

export type DocumentaryRequestContextV1 = Readonly<{
  request_id: BrandedIdentifier<"DocumentaryRequestId">;
  correlation_id: CorrelationId;
  principal_id: PrincipalId;
  session_id: SessionId;
  membership_id: MembershipId;
  tenant_id: TenantId;
  company_id: CompanyId;
  resource: string;
  purpose: string;
  policy_version: PolicyVersionId;
  participation_context_id: ParticipationContextId;
  membership_state_version: string;
  ownership_reference: string;
  company_selection_reference: string;
  valid_from: string;
  expires_at: string;
}>;

export type DocumentarySourceV1 = Readonly<{
  source_id: string;
  byte_length: number;
  sha256: string;
} & (
  | { kind: "XLSX"; provenance: "USER_SUPPLIED_DOCUMENT" }
  | { kind: "USER_STATEMENT"; provenance: "USER_REPORTED_UNVERIFIED" }
)>;

export type DocumentaryRequestBindingV1 = Readonly<{
  version: 1;
  capability: typeof DOCUMENTARY_CAPABILITY_V1;
  context: DocumentaryRequestContextV1;
  sources: readonly DocumentarySourceV1[];
  manifest_digest: string;
  binding_digest: string;
}>;

export type DocumentaryDecisionCandidateV1 = Readonly<{
  version: 1;
  decision_id: AuthorizationDecisionId;
  capability: string;
  outcome: "ADMITTED" | "DENIED";
  binding_digest: string;
  coverage: readonly DocumentarySourceV1[];
  issued_at: string;
  expires_at: string;
  consumption_state: "NOT_ISSUED" | "ISSUED" | "CONSUMED";
}>;

/**
 * Trusted observations supplied by the future authority runtime at consumption.
 * UNUSED is a precondition. Delivery requires a durable unique claim on the
 * server-issued request ID in addition to the conditional decision transition
 * from ISSUED to CONSUMED. The runtime must enforce both before delivery and
 * handle failure between claiming and delivery. This module reserves neither.
 */
export type DocumentaryCurrentStateV1 = Readonly<{
  context: DocumentaryRequestContextV1;
  participation_status: "ACTIVE" | "INELIGIBLE";
  request_usage: "UNUSED" | "USED";
}>;

const contextKeys = [
  "request_id", "correlation_id", "principal_id", "session_id", "membership_id",
  "tenant_id", "company_id", "resource", "purpose", "policy_version",
  "participation_context_id", "membership_state_version", "ownership_reference",
  "company_selection_reference", "valid_from", "expires_at",
] as const satisfies readonly (keyof DocumentaryRequestContextV1)[];
const sourceKeys = ["source_id", "kind", "byte_length", "sha256", "provenance"] as const;
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const isDigest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isText = (value: unknown) => typeof value === "string" && value.length > 0 && value === value.trim();

function instant(value: string) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) {
    throw new Error("DOCUMENTARY_AUTHORITY_TIME_INVALID");
  }
  return ms;
}

function manifest(sources: readonly DocumentarySourceV1[]) {
  if (!Array.isArray(sources) || sources.length === 0) throw new Error("DOCUMENTARY_MANIFEST_EMPTY");
  const checked = Array.from(sources, (source): DocumentarySourceV1 => {
    if (!source || Object.keys(source).length !== sourceKeys.length ||
        !sourceKeys.every(key => Object.hasOwn(source, key)) || !isText(source.source_id) ||
        !isDigest(source.sha256) || !Number.isSafeInteger(source.byte_length) || source.byte_length <= 0 ||
        !((source.kind === "XLSX" && source.provenance === "USER_SUPPLIED_DOCUMENT") ||
          (source.kind === "USER_STATEMENT" && source.provenance === "USER_REPORTED_UNVERIFIED"))) {
      throw new Error("DOCUMENTARY_SOURCE_INVALID");
    }
    const { source_id, kind, byte_length, sha256, provenance } = source;
    return Object.freeze({ source_id, kind, byte_length, sha256, provenance }) as DocumentarySourceV1;
  });
  checked.sort((a, b) => a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0);
  if (new Set(checked.map(source => source.source_id)).size !== checked.length) {
    throw new Error("DOCUMENTARY_SOURCE_ID_DUPLICATE");
  }
  return Object.freeze(checked);
}

const manifestDigest = (sources: readonly DocumentarySourceV1[]) => digest(JSON.stringify([
  "planneragent.documentary-manifest.v1",
  sources.map(source => sourceKeys.map(key => source[key])),
]));

/** The caller must derive context, source IDs and provenance server-side. This hashes descriptors only. */
export function createDocumentaryRequestBindingV1(
  context: DocumentaryRequestContextV1,
  sources: readonly DocumentarySourceV1[],
): DocumentaryRequestBindingV1 {
  if (!context || Object.keys(context).length !== contextKeys.length ||
      !contextKeys.every(key => Object.hasOwn(context, key) && isText(context[key])) ||
      instant(context.valid_from) >= instant(context.expires_at)) {
    throw new Error("DOCUMENTARY_AUTHORITY_CONTEXT_INVALID");
  }
  const normalizedContext = Object.freeze({ ...context });
  const normalizedSources = manifest(sources);
  const manifest_digest = manifestDigest(normalizedSources);
  const binding_digest = digest(JSON.stringify([
    "planneragent.documentary-request.v1", DOCUMENTARY_CAPABILITY_V1,
    contextKeys.map(key => normalizedContext[key]), manifest_digest,
  ]));
  return Object.freeze({
    version: 1, capability: DOCUMENTARY_CAPABILITY_V1, context: normalizedContext,
    sources: normalizedSources, manifest_digest, binding_digest,
  });
}

function rebuild(binding: DocumentaryRequestBindingV1) {
  const canonical = createDocumentaryRequestBindingV1(binding.context, binding.sources);
  if (binding.version !== canonical.version || binding.capability !== canonical.capability ||
      binding.manifest_digest !== canonical.manifest_digest || binding.binding_digest !== canonical.binding_digest) {
    throw new Error("DOCUMENTARY_AUTHORITY_BINDING_INVALID");
  }
  return canonical;
}

/** Validate the originals against the binding. Callers must retain control of the verified bytes. */
export function verifyDocumentaryPayloadsV1(
  binding: DocumentaryRequestBindingV1,
  payloads: readonly Readonly<{ source_id: string; bytes: Uint8Array }>[],
): boolean {
  try {
    const { sources } = rebuild(binding);
    const byId = new Map(payloads.map(payload => [payload.source_id, payload.bytes]));
    return payloads.length === sources.length && byId.size === sources.length && sources.every(source => {
      const bytes = byId.get(source.source_id);
      return bytes instanceof Uint8Array && bytes.byteLength === source.byte_length && digest(bytes) === source.sha256;
    });
  } catch {
    return false;
  }
}

/** Checks compatibility between trusted inputs. It does not authenticate, authorize, issue or consume. */
export function evaluateDocumentaryContractV1(input: Readonly<{
  binding: DocumentaryRequestBindingV1;
  decision: DocumentaryDecisionCandidateV1;
  current: DocumentaryCurrentStateV1;
  evaluated_at: string;
}>) {
  let eligible = false;
  try {
    const binding = rebuild(input.binding);
    const { decision, current } = input;
    const now = instant(input.evaluated_at);
    const issued = instant(decision.issued_at);
    const expires = instant(decision.expires_at);
    eligible = decision.version === 1 && isText(decision.decision_id) &&
      decision.capability === DOCUMENTARY_CAPABILITY_V1 && decision.outcome === "ADMITTED" &&
      decision.binding_digest === binding.binding_digest &&
      manifestDigest(manifest(decision.coverage)) === binding.manifest_digest &&
      current.participation_status === "ACTIVE" && current.request_usage === "UNUSED" &&
      createDocumentaryRequestBindingV1(current.context, binding.sources).binding_digest === binding.binding_digest &&
      instant(binding.context.valid_from) <= issued && issued <= now &&
      now < expires && expires <= instant(binding.context.expires_at) &&
      decision.consumption_state === "ISSUED";
  } catch {
    eligible = false;
  }
  return Object.freeze({ eligible, grants_authority: false as const, grants_execution: false as const });
}
