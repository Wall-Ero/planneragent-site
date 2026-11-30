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

export type ProtectedDocumentaryResponseV1 = EnvelopeV1 & ObservationOnlyV1 & (
  | Readonly<{ outcome: "HISTORICAL_OBSERVATION"; text: string; acquired_at: string; provenance_refs: readonly string[] }>
  | Readonly<{ outcome: "ABSTAINED"; reason: "HISTORICAL_ONLY"; text: string }>
);

export type ProtectedDocumentaryFailureV1 = EnvelopeV1 & Readonly<{
  error: "INVALID_REQUEST" | "DENIED" | "EVIDENCE_UNAVAILABLE" | "SERVICE_UNAVAILABLE";
}>;

export function isProtectedDocumentaryResponseV1(value: unknown, requestId: string): value is ProtectedDocumentaryResponseV1 {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  if (body.version !== 1 || body.kind !== PROTECTED_DOCUMENTARY_KIND_V1 || body.request_id !== requestId ||
      typeof body.text !== "string" || !body.text.trim() || body.current_next_step_candidate_id !== null) return false;
  const keys = Object.keys(body).sort().join(",");
  if (body.outcome === "ABSTAINED") {
    return body.reason === "HISTORICAL_ONLY" && keys === "current_next_step_candidate_id,kind,outcome,reason,request_id,text,version";
  }
  return body.outcome === "HISTORICAL_OBSERVATION" &&
    keys === "acquired_at,current_next_step_candidate_id,kind,outcome,provenance_refs,request_id,text,version" &&
    typeof body.acquired_at === "string" && Number.isFinite(Date.parse(body.acquired_at)) &&
    new Date(body.acquired_at).toISOString() === body.acquired_at &&
    Array.isArray(body.provenance_refs) && body.provenance_refs.length > 0 &&
    body.provenance_refs.every(ref => typeof ref === "string" && !!ref.trim());
}
