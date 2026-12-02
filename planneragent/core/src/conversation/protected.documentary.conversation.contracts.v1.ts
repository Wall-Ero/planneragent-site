export const PROTECTED_DOCUMENTARY_HEADER_V1 = "X-PA-Protected-Documentary";
export const PROTECTED_DOCUMENTARY_KIND_V1 = "PROTECTED_DOCUMENTARY";
export const PROTECTED_DOCUMENTARY_CURRENT_QUESTION_V1 =
  "A che punto siamo con lo sviluppo e qual è la prossima attività da svolgere?";
export const PROTECTED_DOCUMENTARY_HISTORICAL_QUESTION_V1 =
  "Qual era lo stato dello sviluppo nello snapshot storico ammesso?";

export type ProtectedDocumentaryIntentV1 = "CURRENT_STATUS" | "HISTORICAL_STATUS";

export function selectProtectedDocumentaryIntentV1(message: unknown): ProtectedDocumentaryIntentV1 | undefined {
  if (typeof message !== "string") return undefined;
  const question = message.trim().normalize("NFC");
  if (question === PROTECTED_DOCUMENTARY_CURRENT_QUESTION_V1) return "CURRENT_STATUS";
  if (question === PROTECTED_DOCUMENTARY_HISTORICAL_QUESTION_V1) return "HISTORICAL_STATUS";
}

type EnvelopeV1 = Readonly<{ version: 1; request_id: string; kind: typeof PROTECTED_DOCUMENTARY_KIND_V1 }>;
type ObservationOnlyV1 = Readonly<{ current_next_step_candidate_id: null }>;

type CurrentCandidateV1 =
  | Readonly<{ current_next_step_candidate_id: string; candidate_reason: "UNIQUE_ELIGIBLE"; candidate_evidence_refs: readonly string[] }>
  | Readonly<{ current_next_step_candidate_id: null; candidate_reason: "INCOMPLETE_EVIDENCE" | "AMBIGUOUS" | "NO_ELIGIBLE"; candidate_evidence_refs: readonly [] }>;

export type ProtectedDocumentaryResponseV1 = EnvelopeV1 & (
  | (ObservationOnlyV1 & Readonly<{ outcome: "HISTORICAL_OBSERVATION"; text: string; acquired_at: string; provenance_refs: readonly string[] }>)
  | (ObservationOnlyV1 & Readonly<{ outcome: "ABSTAINED"; reason: "HISTORICAL_ONLY" | "CURRENT_UNVERIFIABLE"; text: string }>)
  | (CurrentCandidateV1 & Readonly<{
      outcome: "CURRENT_OBSERVATION"; text: string; stream_id: "DEV-02"; synthetic: true;
      revision_ref: string; original_retention_id: string; acquired_at: string;
      evidence_as_of: string; evaluated_at: string; provenance_refs: readonly string[];
    }>)
);

export type ProtectedDocumentaryFailureV1 = EnvelopeV1 & Readonly<{
  error: "INVALID_REQUEST" | "DENIED" | "EVIDENCE_UNAVAILABLE" | "SERVICE_UNAVAILABLE";
}>;

const instant = (x: unknown): x is string =>
  typeof x === "string" && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const refs = (x: unknown): x is readonly string[] =>
  Array.isArray(x) && x.every(ref => typeof ref === "string" && /^[^\s\u0000-\u001f\u007f]+$/u.test(ref));

export function isProtectedDocumentaryResponseV1(value: unknown, requestId: string): value is ProtectedDocumentaryResponseV1 {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  if (body.version !== 1 || body.kind !== PROTECTED_DOCUMENTARY_KIND_V1 || body.request_id !== requestId ||
      typeof body.text !== "string" || !body.text.trim()) return false;
  const keys = Object.keys(body).sort().join(",");
  if (body.outcome === "CURRENT_OBSERVATION") {
    if (keys !== "acquired_at,candidate_evidence_refs,candidate_reason,current_next_step_candidate_id,evaluated_at,evidence_as_of,kind,original_retention_id,outcome,provenance_refs,request_id,revision_ref,stream_id,synthetic,text,version" ||
        body.synthetic !== true || body.stream_id !== "DEV-02" ||
        typeof body.revision_ref !== "string" || !/^revision:synthetic:[A-Za-z0-9._-]+$/u.test(body.revision_ref) ||
        typeof body.original_retention_id !== "string" || !/^canonical-documentary-evidence-retention:sha256:[a-f0-9]{64}$/u.test(body.original_retention_id) ||
        !instant(body.acquired_at) || !instant(body.evidence_as_of) || !instant(body.evaluated_at) ||
        body.acquired_at > body.evidence_as_of || body.evidence_as_of > body.evaluated_at ||
        !refs(body.provenance_refs) || !body.provenance_refs.length || !refs(body.candidate_evidence_refs)) return false;
    if (body.candidate_reason === "UNIQUE_ELIGIBLE") {
      return typeof body.current_next_step_candidate_id === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(body.current_next_step_candidate_id) &&
        body.current_next_step_candidate_id !== "DEV-02" && !!body.candidate_evidence_refs.length &&
        body.candidate_evidence_refs.every(ref => (body.provenance_refs as readonly string[]).includes(ref));
    }
    return body.current_next_step_candidate_id === null && !body.candidate_evidence_refs.length &&
      (body.candidate_reason === "INCOMPLETE_EVIDENCE" || body.candidate_reason === "AMBIGUOUS" || body.candidate_reason === "NO_ELIGIBLE");
  }
  if (body.current_next_step_candidate_id !== null) return false;
  if (body.outcome === "ABSTAINED") {
    return (body.reason === "HISTORICAL_ONLY" || body.reason === "CURRENT_UNVERIFIABLE") &&
      keys === "current_next_step_candidate_id,kind,outcome,reason,request_id,text,version";
  }
  return body.outcome === "HISTORICAL_OBSERVATION" &&
    keys === "acquired_at,current_next_step_candidate_id,kind,outcome,provenance_refs,request_id,text,version" &&
    instant(body.acquired_at) && Array.isArray(body.provenance_refs) && body.provenance_refs.length > 0 &&
    body.provenance_refs.every(ref => typeof ref === "string" && !!ref.trim());
}
