import { describe, expect, it } from "vitest";
import { identifier } from "../../contracts/identifiers.v1";
import {
  createDocumentaryRequestBindingV1, evaluateDocumentaryContractV1,
  verifyDocumentaryPayloadsV1, type DocumentaryDecisionCandidateV1,
} from "../documentary.authorization.contracts.v1";

const start = "2026-01-01T00:00:00.000Z";
const end = "2026-01-01T00:01:00.000Z";
const now = "2026-01-01T00:00:20.000Z";
const context = {
  request_id: identifier("DocumentaryRequestId", "request:1"),
  correlation_id: identifier("CorrelationId", "correlation:1"),
  principal_id: identifier("PrincipalId", "principal:1"),
  session_id: identifier("SessionId", "session:1"),
  membership_id: identifier("MembershipId", "membership:1"),
  tenant_id: identifier("TenantId", "tenant:1"),
  company_id: identifier("CompanyId", "company:1"),
  resource: "evidence:case",
  purpose: "manual-introduction",
  policy_version: identifier("PolicyVersionId", "policy:1"),
  participation_context_id: identifier("ParticipationContextId", "participation:1"),
  membership_state_version: "membership:v1",
  ownership_reference: "ownership:1",
  company_selection_reference: "selection:1",
  valid_from: start,
  expires_at: end,
};
const payloads = [new Uint8Array([0x50, 0x4b, 1]), new TextEncoder().encode("Synthetic statement")];
const sources = [
  { source_id: "document:1", kind: "XLSX", byte_length: 3, sha256: "a16cb5f00c154874af387647d88654370602d9f7344c95cedc085ab086962b19", provenance: "USER_SUPPLIED_DOCUMENT" },
  { source_id: "statement:1", kind: "USER_STATEMENT", byte_length: 19, sha256: "7a6650d20cf44eb480470545d8628b5d4410656306d961d5cf07c3b4be7b8919", provenance: "USER_REPORTED_UNVERIFIED" },
] as const;
const request = () => createDocumentaryRequestBindingV1(context, sources);

function scenario() {
  const binding = request();
  const decision: DocumentaryDecisionCandidateV1 = {
    version: 1, decision_id: identifier("AuthorizationDecisionId", "decision:1"),
    outcome: "ADMITTED", capability: "INTRODUCE_DOCUMENTARY_EVIDENCE", binding_digest: binding.binding_digest,
    coverage: binding.sources, issued_at: start, expires_at: end, consumption_state: "ISSUED",
  };
  return { binding, decision, current: { context, participation_status: "ACTIVE" as const, request_usage: "UNUSED" as const }, evaluated_at: now };
}

describe("documentary authority contract", () => {
  it("binds two distinct sources deterministically and copies the manifest", () => {
    const mutable = sources.map(source => ({ ...source, source_id: String(source.source_id) }));
    const first = createDocumentaryRequestBindingV1({ ...context }, mutable);
    mutable.reverse();
    expect(createDocumentaryRequestBindingV1(context, mutable)).toEqual(first);
    mutable[0]!.source_id = "changed";
    expect(first.sources.map(source => source.source_id)).toEqual(["document:1", "statement:1"]);
    expect(Object.isFrozen(first.sources[0])).toBe(true);
    expect(Object.isFrozen(first.context)).toBe(true);
  });

  it("reports full coverage as contractual eligibility with no operational authority", () => {
    expect(evaluateDocumentaryContractV1(scenario())).toEqual({
      eligible: true, grants_authority: false, grants_execution: false,
    });
  });

  it("rejects upload-only, partial, substituted or unqualified coverage", () => {
    const value = scenario();
    for (const decision of [
      { ...value.decision, capability: "UPLOAD_DATA" },
      { ...value.decision, outcome: "DENIED" as const },
      { ...value.decision, coverage: [sources[0]] },
      { ...value.decision, coverage: [sources[0], { ...sources[1], sha256: "a".repeat(64) }] },
    ]) expect(evaluateDocumentaryContractV1({ ...value, decision }).eligible).toBe(false);
  });

  it("rejects duplicates, malformed digests and client-supplied trust assertions", () => {
    for (const manifest of [
      [sources[0], { ...sources[1], source_id: sources[0].source_id }],
      [{ ...sources[0], sha256: "wrong" }],
      [{ ...sources[1], provenance: "PROVIDER_VERIFIED" }],
      [{ ...sources[1], principal_id: context.principal_id }],
    ]) expect(() => createDocumentaryRequestBindingV1(context, manifest as unknown as typeof sources)).toThrow();
  });

  it("verifies the exact bytes for each source and detects modification of either payload", () => {
    const input = sources.map((source, i) => ({ source_id: source.source_id, bytes: payloads[i]! }));
    expect(verifyDocumentaryPayloadsV1(request(), input)).toBe(true);
    for (const i of [0, 1]) {
      const changed = input.map(item => ({ ...item, bytes: item.bytes.slice() }));
      changed[i]!.bytes[0] ^= 1;
      expect(verifyDocumentaryPayloadsV1(request(), changed)).toBe(false);
    }
    expect(verifyDocumentaryPayloadsV1(request(), input.slice(1))).toBe(false);
    expect(verifyDocumentaryPayloadsV1(request(), [...input, input[0]!])).toBe(false);
  });

  it("rejects a decision when the request manifest is removed, extended or modified", () => {
    const value = scenario();
    for (const manifest of [
      [sources[0]],
      [...sources, { ...sources[0], source_id: "document:2" }],
      [sources[0], { ...sources[1], sha256: "b".repeat(64) }],
    ]) {
      const binding = createDocumentaryRequestBindingV1(context, manifest);
      expect(evaluateDocumentaryContractV1({ ...value, binding }).eligible).toBe(false);
    }
    expect(evaluateDocumentaryContractV1({
      ...value, binding: { ...value.binding, sources: [sources[0]] },
    }).eligible).toBe(false);
  });

  it.each([
    "request_id", "correlation_id", "principal_id", "session_id", "membership_id",
    "tenant_id", "company_id", "resource", "purpose", "policy_version",
    "membership_state_version", "ownership_reference", "company_selection_reference",
  ] as const)("rejects a substituted %s", key => {
    const value = scenario();
    const substituted = { ...context, [key]: identifier("Substitution", "different") };
    expect(evaluateDocumentaryContractV1({
      ...value, binding: createDocumentaryRequestBindingV1(substituted as typeof context, sources),
      current: { ...value.current, context: substituted as typeof context },
    }).eligible).toBe(false);
    expect(evaluateDocumentaryContractV1({
      ...value, current: { ...value.current, context: substituted as typeof context },
    }).eligible).toBe(false);
  });

  it("rejects expired or unissued decisions and previously used request identities", () => {
    const value = scenario();
    expect(evaluateDocumentaryContractV1({ ...value, evaluated_at: end }).eligible).toBe(false);
    expect(evaluateDocumentaryContractV1({
      ...value, decision: { ...value.decision, expires_at: now },
    }).eligible).toBe(false);
    for (const consumption_state of ["CONSUMED", "NOT_ISSUED"] as const) {
      expect(evaluateDocumentaryContractV1({
        ...value, decision: { ...value.decision, consumption_state },
      }).eligible).toBe(false);
    }
    expect(evaluateDocumentaryContractV1({
      ...value, current: { ...value.current, request_usage: "USED" },
    }).eligible).toBe(false);
    expect(evaluateDocumentaryContractV1({
      ...value, current: { ...value.current, participation_status: "INELIGIBLE" },
    }).eligible).toBe(false);
  });
});
