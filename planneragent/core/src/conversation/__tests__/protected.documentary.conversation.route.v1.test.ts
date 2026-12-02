import { expect, it, vi } from "vitest";
import worker from "../../worker";
import type { Env } from "../../types/env";

import { createHash } from "node:crypto";
import { createOperationalDomainEvidenceProfileV1 } from "../../cognition/canonical.operational.roles.v1";
import gateway from "../../../../gateway/src/index";
import { AnonymousConversationClientV1 } from "../../../../ui/conversation.client";
import {
  bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1,
} from "../../cockpit/operational.signal.evaluation.scope.v1";
import { buildGraphVersionV1, semanticReferenceV1 } from "../../governance/organizational-authority/organizational.authority.runtime.v1";
import { createCanonicalDocumentaryEvidenceRetentionV1 } from "../../reality/canonical.documentary.evidence.retention.v1";
import { classifyGovernedOperationalEvidenceV1 } from "../../reality/governed.operational.representation.v1";
import { PUBLIC_CONVERSATION_CONTEXT_HEADER_V1 as CONTEXT, PUBLIC_CONVERSATION_ID_HEADER_V1 as ID } from "../anonymous.vision.conversation.contracts.v1";
import { anonymousVisionConversationRouteV1 } from "../anonymous.vision.conversation.route.v1";
import {
  PROTECTED_DOCUMENTARY_CURRENT_QUESTION_V1 as CURRENT,
  PROTECTED_DOCUMENTARY_HISTORICAL_QUESTION_V1 as HISTORICAL,
  PROTECTED_DOCUMENTARY_HEADER_V1 as HEADER,
} from "../protected.documentary.conversation.contracts.v1";
import { conversationRequestBoundaryV1 } from "../protected.documentary.conversation.route.v1";

it("intercepts the qualified current-status question at the Worker even without a session", async () => {
  const waitUntil = vi.fn();
  const result = await worker.fetch(new Request("https://cockpit.invalid/conversation", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ version: 1, request_id: "synthetic:red",
      message: "A che punto siamo con lo sviluppo e qual è la prossima attività da svolgere?" }),
  }), {} as Env, { waitUntil } as unknown as ExecutionContext);
  expect(result.status).toBe(401);
  expect(result.headers.get("cache-control")).toBe("no-store");
  await expect(result.json()).resolves.toMatchObject({
    version: 1, request_id: "synthetic:red", kind: "PROTECTED_DOCUMENTARY", error: "DENIED",
  });
  expect(waitUntil).not.toHaveBeenCalled();
});

const origin = "https://cockpit.invalid";
const cookie = "planneragent_session=session:fixture";
const issued = "2026-11-29T09:00:00.000Z";
const asOf = "2026-11-29T09:15:00.000Z";
const expiry = "2026-11-29T10:00:00.000Z";
const tenant = "tenant:fixture", company = "company:fixture", principal = "principal:fixture";
const member = "membership:fixture", actor = "actor:fixture", binding = "binding:fixture";
const root = "root:fixture", responsibility = "responsibility:fixture", chain = "chain:fixture", declaration = "declaration:fixture";
const v1 = "OAG_AUTHORITY_POLICY_V1", v2 = "OAG_AUTHORITY_POLICY_V2";
const scope = {
  domain: "fixture.documentary", intents: ["INFORM"], scopes: ["DEV-02"], limits: [],
  team_or_subordinate_actor_ids: [], operational_constraints: [],
} as const;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const bytes = new TextEncoder().encode("DEV-02: stato storico sintetico.");
const documentDigest = createHash("sha256").update(bytes).digest("hex");
const documentRef = "source:fixture", provenance = "capture:fixture", admissionRef = "admission:fixture";

type Variant =
  | "expired-session" | "revoked-session" | "principal" | "membership" | "tenant" | "company" | "no-selection"
  | "no-actor" | "no-proof" | "revoked-proof" | "expired-proof" | "scope" | "no-admission" | "tampered-retention"
  | "tampered-bytes" | "read-error";

function fixture(variant?: Variant) {
  const calls: string[] = [];
  let sampledAt = asOf;
  const now = vi.fn(() => asOf);
  let sourceIdentity = "origin:fixture";
  let evaluationTime = asOf;
  const actorRow = {
    binding_id: binding, actor_id: actor, principal_id: principal, membership_id: member,
    tenant_id: tenant, company_id: company, effective_from: issued, policy_id: v1,
    binding_reference: "oir:fixture", causal_references_json: "[]", membership_activated_at: issued,
    principal_state: "ACTIVE", membership_state: "ACTIVE",
  };
  const bindingRef = semanticReferenceV1("ACTOR_BINDING", binding, {
    version: 1, tenant_id: tenant, binding: {
      version: 1, oag_actor_binding_id: binding, oag_actor_id: actor, principal_id: principal, membership_id: member,
      company_id: company, lifecycle_state: "ACTIVE", bound_at: issued, binding_reference: actorRow.binding_reference,
    }, effective_from: issued, policy_id: v1, causal_references: [],
  });
  const graph = buildGraphVersionV1({
    version: 1, tenant_id: tenant, company_id: company, policy_id: v2, effective_from: issued,
    correlation_id: "graph:fixture", causal_references: [],
    state_references: [bindingRef, semanticReferenceV1("ROOT", root, root),
      semanticReferenceV1("RESPONSIBILITY", responsibility, responsibility), semanticReferenceV1("CONFIRMATION", chain, chain)],
  });
  const semantic = {
    authority_source_class: "ORGANIZATIONAL_OPERATIONAL_AUTHORITY", authority_basis: "DIRECT", oag_actor_id: actor,
    oag_actor_binding_id: binding, principal_id: principal, membership_id: member, tenant_id: tenant, company_id: company,
    root_reference: root, responsibility_references: [responsibility], declaration_version_ids: [declaration],
    confirmation_chain_id: chain, confirmation_chain_references: [chain], graph_version: graph.graph_version_id,
    graph_digest: graph.graph_digest, delegation_references: [], effective_scope: scope, policy_id: v2, policy_version: v2,
    policy_numeric_version: 2, issued_at: issued, expires_at: expiry, eligibility_state: "ELIGIBLE",
    invalidation_reasons: [], correlation_id: "proof:fixture",
    causal_references: [chain, graph.graph_version_id, responsibility, root].sort(),
  };
  const proofRecord = (record: typeof semantic) => {
    const authority_proof_id = `oag-authority-proof:sha256:${hash(record)}`;
    return { ...record, authority_proof_id, proof_digest: hash({ authority_proof_id, ...record }) };
  };
  const inputs: { prefix: string; args: unknown[]; rows: object[] }[] = [
    { prefix: "SELECT * FROM oir_server_sessions", args: ["session:fixture"], rows: [{
      session_id: "session:fixture", principal_id: principal, external_authentication_identity_id: "identity:fixture",
      issued_at: issued, expires_at: variant === "expired-session" ? asOf : expiry,
      lifecycle_state: variant === "revoked-session" ? "REVOKED" : "ACTIVE",
    }] },
    { prefix: "SELECT * FROM oir_principals", args: [principal],
      rows: [{ principal_id: principal, lifecycle_state: variant === "principal" ? "SUSPENDED" : "ACTIVE" }] },
    { prefix: "SELECT membership_id, principal_id, company_id", args: [principal], rows: [{
      membership_id: member, principal_id: principal, company_id: company, state_version: issued, lifecycle_state: "ACTIVE",
    }] },
    { prefix: "SELECT selections.company_selection_id", args: ["session:fixture"],
      rows: variant === "no-selection" ? [] : [{
        company_selection_id: "selection:fixture", selection_reference: "selection:fixture", session_id: "session:fixture",
        principal_id: principal, membership_id: variant === "membership" ? "wrong:member" : member,
        selected_at: issued, invalidated_at: null, company_id: variant === "company" ? "wrong:company" : company,
      }] },
    { prefix: "SELECT ownership.company_id", args: [company, asOf, asOf], rows: [{
      company_id: company, tenant_id: variant === "tenant" ? "wrong:tenant" : tenant, ownership_reference: "ownership:fixture",
    }] },
    { prefix: "SELECT membership_roles.platform_role_id", args: [member], rows: [] },
    { prefix: "SELECT g.graph_version_id,g.graph_digest", args: [tenant, company], rows: [graph] },
    { prefix: "SELECT * FROM oag_can_graph_versions", args: [graph.graph_version_id],
      rows: [{ ...graph, causal_references_json: "[]" }] },
    { prefix: "SELECT kind,identity,semantic_digest", args: [graph.graph_version_id], rows: [...graph.state_references] },
    { prefix: "SELECT b.binding_id, b.actor_id", args: [asOf, graph.graph_version_id, principal, member, tenant, company],
      rows: variant === "no-actor" ? [] : [actorRow] },
    { prefix: "SELECT * FROM oag_can_policies", args: [], rows: [{ policy_id: v2, effective_from: issued,
      max_effective_authority_proof_lifetime_seconds: 3600, causal_references_json: "[]" }] },
    { prefix: "SELECT b.*,pr.lifecycle_state", args: [actor, principal, tenant, company], rows: [actorRow] },
    { prefix: "SELECT r.*,c.chain_id", args: [actor, tenant, company], rows: variant === "revoked-proof" ? [] : [{
      ...actorRow, canonical_root_id: root, actor_binding_id: binding, domain: scope.domain,
      root_scope: JSON.stringify(scope), root_from: issued, scope_json: JSON.stringify(scope),
      responsibility_id: responsibility, subject_actor_id: actor, declaration_version_id: declaration, lifecycle_state: "ACTIVE",
      confirmation_chain_id: chain, chain_id: chain, chain_subject: actor, chain_declaration: declaration,
      steps_json: "[]", terminal_scope_json: JSON.stringify(scope), chain_graph: graph.graph_version_id,
      subject_fact_id: responsibility, chain_from: issued, evidence_references_json: "[]", chain_causes: "[]",
    }] },
    { prefix: "SELECT * FROM oag_can_authority_proofs", args: [actor, principal, tenant, company],
      rows: variant === "no-proof" ? [] : [{
        ...proofRecord(semantic), ...actorRow,
        responsibility_references_json: JSON.stringify([responsibility]), declaration_version_ids_json: JSON.stringify([declaration]),
        delegation_references_json: "[]", graph_version_id: graph.graph_version_id, policy_id: v2, policy_version: 2,
        effective_scope_json: JSON.stringify(scope), invalidation_reasons_json: "[]",
        causal_references_json: JSON.stringify(semantic.causal_references),
        expires_at: variant === "expired-proof" ? asOf : expiry,
      }] },
  ];
  function updateRow(prefix: string, fields: object) {
    const row = inputs.find(input => input.prefix.startsWith(prefix))?.rows[0];
    if (!row) throw new Error("Fixture row missing");
    Object.assign(row, fields);
  }
  function replaceMembership() {
    const membership_id = "membership:replacement";
    updateRow("SELECT membership_id", { membership_id });
    updateRow("SELECT selections.company_selection_id", { membership_id });
    inputs.find(input => input.prefix.startsWith("SELECT membership_roles.platform_role_id"))!.args = [membership_id];
  }
  const audit = vi.fn();
  const forbiddenWrite = vi.fn();
  const fixtureErrors: unknown[] = [];
  // Model only the D1 read boundary. The canonical OIR/OAG/retention functions are real.
  const db = {
    prepare(query: string) {
      const normalized = query.trim().replace(/\s+/g, " ");
      function bind(...args: unknown[]) {
        function rows() {
          const entry = inputs.find(({ prefix }) => normalized.startsWith(prefix));
          try { expect(entry).toBeDefined(); expect(args).toEqual(entry?.args.map(arg => arg === asOf ? sampledAt : arg)); }
          catch (error) { fixtureErrors.push(error); throw error; }
          return entry!.rows;
        }
        return {
          first: async () => rows()[0] ?? null,
          all: async () => ({ results: rows() }),
          run: async () => {
            if (/^INSERT INTO (oir_participation_audit_events|oag_can_authority_proof_audit_events) /u.test(normalized)) {
              audit(normalized, ...args);
              return;
            }
            forbiddenWrite(query);
            throw new Error("Unexpected write");
          },
        };
      }
      return { ...bind(), bind };
    },
    batch: forbiddenWrite,
  } as unknown as D1Database;
  const find = vi.fn<NonNullable<Parameters<typeof conversationRequestBoundaryV1>[2]>["sources"]["find"]>(async query => {
    calls.push("admission");
    expect(query).toMatchObject({ tenant_id: tenant, company_id: company, requested_scope: scope });
    if (variant === "no-admission") return [];
    const evaluation_scope = await bindOperationalSignalsToScopeV1({
      request_id: query.correlation_id, company_id: company, evidence_as_of: issued, evaluated_at: evaluationTime,
      scope: await createOperationalSignalEvaluationScopeV1({
        version: 1, scope_type: "REQUEST_DATASET", request_id: query.correlation_id, company_id: company,
        domain: scope.domain, evidence_selection_ref: admissionRef, source_snapshot_ref: "snapshot:fixture",
      }),
    });
    const introduction = classifyGovernedOperationalEvidenceV1({
      version: 1, evidence_ref: documentRef, evidence_kind: "CSV", provenance_refs: [provenance], causal_lineage_refs: ["lineage:fixture"],
    });
    if (introduction.introduction_mode !== "REQUEST_BOUND_AD_HOC") throw new Error("fixture requires documentary admission");
    const retention = await createCanonicalDocumentaryEvidenceRetentionV1({
      tenant_id: tenant, evaluation_scope, composition: null, selected_entries: [{
        documentary_ref: documentRef, introduction, source_document_digest: documentDigest,
        original_source_identity_ref: sourceIdentity, source_observation_time: { kind: "UNKNOWN" }, documentary_acquired_at: issued,
      }],
    });
    return [{
      admission_ref: admissionRef, documentary_ref: documentRef, expected_sha256: documentDigest, requested_scope: scope,
      evaluation_scope, retention_id: retention.retention_id, retention: variant === "tampered-retention"
        ? { ...retention, entries: [] } : retention,
    }];
  });
  const read = vi.fn(async () => {
    calls.push("bytes");
    if (variant === "read-error") throw new Error("internal fixture error");
    return variant === "tampered-bytes" ? new Uint8Array([1, 2, 3]) : bytes;
  });
  const provider = vi.fn<typeof fetch>(async () => { throw new Error("unexpected provider"); });
  const shadow = vi.fn();
  const continuity = vi.fn(() => { throw new Error("unexpected continuity"); });
  const publicCalls = vi.fn((request: Request) => anonymousVisionConversationRouteV1(request, {}, {
    fetch: provider, wait_until: shadow,
    continuity_repository: new Proxy({} as NonNullable<Parameters<typeof anonymousVisionConversationRouteV1>[2]>["continuity_repository"] & object, { get: continuity }),
  }));
  const dependencies = {
    db, now: () => { sampledAt = now(); return sampledAt; }, tenant_id: tenant, company_id: company,
    requested_scope: variant === "scope" ? { ...scope, scopes: ["outside:scope"] } : scope,
    sources: { mode: "SYNTHETIC_OFFLINE_ONLY" as const, find }, readHistoricalBytes: read,
  };
  const dispatch = (request: Request) => conversationRequestBoundaryV1(request, publicCalls, dependencies);
  function expectIsolated() {
    expect(fixtureErrors).toEqual([]);
    for (const counter of [publicCalls, provider, shadow, continuity, forbiddenWrite]) expect(counter).not.toHaveBeenCalled();
  }
  return {
    calls, dispatch, find, read, audit, expectIsolated, publicCalls, dependencies, now, updateRow, replaceMembership,
    replaceProof() {
      updateRow("SELECT * FROM oag_can_authority_proofs",
        proofRecord({ ...semantic, correlation_id: "proof:replacement" }));
    },
    changeSourceIdentity: () => { sourceIdentity = "origin:replacement"; },
    changeEvaluationTime: () => { evaluationTime = "2026-11-29T09:10:00.000Z"; },
  };
}

function request(message = HISTORICAL, session = cookie, data = {}, headers = {}) {
  return new Request(`${origin}/conversation`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(session ? { cookie: session } : {}), ...headers },
    body: JSON.stringify({ version: 1, request_id: "request:fixture", message, ...data }),
  });
}

async function expectProtected(response: Response, status: number, body: object, requestId = "request:fixture") {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.has(CONTEXT)).toBe(false);
  expect(response.headers.has(ID)).toBe(false);
  await expect(response.json()).resolves.toMatchObject({ version: 1, request_id: requestId, kind: "PROTECTED_DOCUMENTARY", ...body });
}

it("renders the authorized historical result through the existing client, Gateway and protected boundary", async () => {
  const f = fixture();
  const requests: { headers: Headers; request_id: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const req = new Request(new URL(String(input), origin), init);
    req.headers.set("cookie", cookie);
    const { request_id } = JSON.parse(String(init?.body)) as { request_id: string };
    requests.push({ headers: new Headers(req.headers), request_id });
    return gateway.fetch(req as Parameters<typeof gateway.fetch>[0], { CORE: { fetch: f.dispatch } });
  };
  const client = new AnonymousConversationClientV1(fetcher);
  const result = await client.send(HISTORICAL);
  expect(result).toMatchObject({ status: "RESPONSE", response: {
    kind: "PROTECTED_DOCUMENTARY", request_id: requests[0]!.request_id,
    outcome: "HISTORICAL_OBSERVATION", current_next_step_candidate_id: null,
    acquired_at: issued, provenance_refs: [provenance], text: expect.stringContaining("stato storico sintetico"),
  } });
  expect(requests[0]!.headers.get(HEADER)).toBe("1");
  expect(requests[0]!.headers.has(ID)).toBe(false);
  expect(requests[0]!.headers.has(CONTEXT)).toBe(false);
  expect(f.calls).toEqual(["admission", "admission", "bytes", "admission"]);
  expect(f.read).toHaveBeenCalledWith(expect.objectContaining({
    authority_proof_ref: expect.stringMatching(/^oag-authority-proof:sha256:/), documentary_ref: documentRef,
  }));
  expect(f.audit).toHaveBeenCalled();
  f.expectIsolated();
});

it("answers the mandate question with historical-only abstention before reading source bytes", async () => {
  const f = fixture();
  await expectProtected(await f.dispatch(request(CURRENT, cookie, {}, { [ID]: crypto.randomUUID(), [CONTEXT]: "a".repeat(64) })), 200, {
    outcome: "ABSTAINED", reason: "HISTORICAL_ONLY", current_next_step_candidate_id: null,
  });
  expect(f.calls).toEqual(["admission", "admission"]);
  f.expectIsolated();
});

const beforeRead = "2026-11-29T09:16:00.000Z";
const beforeRelease = "2026-11-29T09:17:00.000Z";

it("lifecycle uses fresh time at both gates while keeping the original documentary reference", async () => {
  const f = fixture();
  f.now.mockReturnValueOnce(asOf).mockReturnValueOnce(beforeRead).mockReturnValueOnce(beforeRelease);
  await expectProtected(await f.dispatch(request()), 200, {
    outcome: "HISTORICAL_OBSERVATION", acquired_at: issued, provenance_refs: [provenance],
    current_next_step_candidate_id: null,
  });
  expect(f.now).toHaveBeenCalledTimes(3);
  expect(f.calls).toEqual(["admission", "admission", "bytes", "admission"]);
  expect(f.read).toHaveBeenCalledOnce();
  expect(f.read).toHaveBeenCalledWith(expect.objectContaining({ expected_sha256: documentDigest }));
  f.expectIsolated();
});

type LifecycleFixture = ReturnType<typeof fixture>;
const changesBeforeRead: [string, (f: LifecycleFixture) => void, number][] = [
  ["session revocation", f => f.updateRow("SELECT * FROM oir_server_sessions", { lifecycle_state: "REVOKED" }), 1],
  ["session expiry", f => { f.now.mockReturnValue(expiry); }, 1],
  ["session rotation", f => f.updateRow("SELECT * FROM oir_server_sessions", { lifecycle_state: "ROTATED" }), 1],
  ["session replacement", f => f.updateRow("SELECT * FROM oir_server_sessions", { session_id: "session:replacement" }), 1],
  ["principal replacement", f => f.updateRow("SELECT * FROM oir_server_sessions", { principal_id: "principal:replacement" }), 1],
  ["membership state version", f => f.updateRow("SELECT membership_id", { state_version: asOf }), 1],
  ["membership replacement", f => f.replaceMembership(), 1],
  ["tenant replacement", f => f.updateRow("SELECT ownership.company_id", { tenant_id: "tenant:replacement" }), 1],
  ["company replacement", f => f.updateRow("SELECT selections.company_selection_id", { company_id: "company:replacement" }), 1],
  ["ownership replacement", f => f.updateRow("SELECT ownership.company_id", { ownership_reference: "ownership:replacement" }), 1],
  ["selection replacement", f => f.updateRow("SELECT selections.company_selection_id", {
    company_selection_id: "selection:replacement", selection_reference: "selection:replacement",
  }), 1],
  ["actor loss", f => f.updateRow("SELECT b.binding_id", { actor_id: "actor:replacement" }), 1],
  ["proof replacement", f => f.replaceProof(), 1],
  ["invalid clock", f => { f.now.mockReturnValue("invalid"); }, 1],
  ["regressive clock", f => { f.now.mockReturnValue(issued); }, 1],
  ["source identity and retention replacement", f => f.changeSourceIdentity(), 2],
  ["documentary evaluation context replacement", f => f.changeEvaluationTime(), 2],
];

it.each(changesBeforeRead)("lifecycle denies %s before the byte read", async (_name, change, lookups) => {
  const f = fixture();
  f.now.mockReturnValue(beforeRead).mockReturnValueOnce(asOf);
  const find = f.find.getMockImplementation()!;
  f.find.mockImplementationOnce(async query => {
    const admitted = await find(query);
    change(f);
    return admitted;
  });
  await expectProtected(await f.dispatch(request()), 403, { error: "DENIED" });
  expect(f.find).toHaveBeenCalledTimes(lookups);
  expect(f.read).not.toHaveBeenCalled();
  f.expectIsolated();
});

it("lifecycle denies release when the proof is revoked during the byte read", async () => {
  const f = fixture();
  f.now.mockReturnValueOnce(asOf).mockReturnValueOnce(beforeRead).mockReturnValueOnce(beforeRelease);
  const read = f.read.getMockImplementation()!;
  f.read.mockImplementationOnce(async () => {
    const result = await read();
    f.updateRow("SELECT r.*,c.chain_id", { root_until: beforeRelease });
    return result;
  });
  const result = await f.dispatch(request());
  const safe = result.clone();
  await expectProtected(result, 403, { error: "DENIED" });
  expect(Object.keys(await safe.json() as object).sort()).toEqual(["error", "kind", "request_id", "version"]);
  expect(f.calls).toEqual(["admission", "admission", "bytes"]);
  f.expectIsolated();
});

it("lifecycle denies release when the clock regresses after the byte read", async () => {
  const f = fixture();
  f.now.mockReturnValueOnce(asOf).mockReturnValueOnce(beforeRead).mockReturnValueOnce(asOf);
  await expectProtected(await f.dispatch(request()), 403, { error: "DENIED" });
  expect(f.calls).toEqual(["admission", "admission", "bytes"]);
  f.expectIsolated();
});

it("lifecycle denies current-status abstention when the proof expires before release", async () => {
  const f = fixture();
  f.updateRow("SELECT * FROM oir_server_sessions", { expires_at: "2026-11-29T11:00:00.000Z" });
  f.now.mockReturnValueOnce(asOf).mockReturnValueOnce(expiry);
  const result = await f.dispatch(request(CURRENT));
  const safe = result.clone();
  await expectProtected(result, 403, { error: "DENIED" });
  expect(Object.keys(await safe.json() as object).sort()).toEqual(["error", "kind", "request_id", "version"]);
  expect(f.calls).toEqual(["admission"]);
  f.expectIsolated();
});

it("keeps the existing public Worker response unchanged", async () => {
  const headers = { [ID]: crypto.randomUUID() };
  const publicRequest = () => request("What can PlannerAgent do?", "", {}, headers);
  const expected = await anonymousVisionConversationRouteV1(publicRequest(), {});
  const actual = await worker.fetch(publicRequest(), {} as Env);
  expect(actual.status).toBe(200);
  const body = await actual.json();
  expect(body).toEqual(await expected.json());
  expect(Object.keys(body as object).sort()).toEqual(["posture", "request_id", "text", "version"]);
  expect(actual.headers.has(CONTEXT)).toBe(expected.headers.has(CONTEXT));
});

it.each(["", "planneragent_session=%ZZ", `${cookie}; ${cookie}`, "planneragent_session=bad%20reference"])(
  "rejects absent, malformed or ambiguous cookie %j before access", async session => {
    const f = fixture();
    await expectProtected(await f.dispatch(request(HISTORICAL, session)), 401, { error: "DENIED" });
    expect(f.calls).toEqual([]);
    f.expectIsolated();
  },
);

it.each([
  "expired-session", "revoked-session", "principal", "membership", "tenant", "company", "no-selection",
  "no-actor", "no-proof", "revoked-proof", "expired-proof", "scope",
] as const)("denies %s before documentary lookup and preserves audit-only writes", async variant => {
  const f = fixture(variant);
  const status = variant.endsWith("-session") ? 401 : 403;
  await expectProtected(await f.dispatch(request()), status, { error: "DENIED" });
  expect(f.calls).toEqual([]);
  if (["no-proof", "revoked-proof", "expired-proof", "scope"].includes(variant)) {
    expect(f.audit.mock.calls.some(([sql]) => String(sql).startsWith("INSERT INTO oag_can_authority_proof_audit_events"))).toBe(true);
  }
  f.expectIsolated();
});

it.each([
  ["no-admission", 404, ["admission"]],
  ["tampered-retention", 404, ["admission"]],
  ["tampered-bytes", 404, ["admission", "admission", "bytes"]],
  ["read-error", 503, ["admission", "admission", "bytes"]],
] as const)("terminates %s within the protected boundary", async (variant, status, expectedCalls) => {
  const f = fixture(variant);
  await expectProtected(await f.dispatch(request()), status, {
    error: variant === "read-error" ? "SERVICE_UNAVAILABLE" : "EVIDENCE_UNAVAILABLE",
  });
  expect(f.calls).toEqual(expectedCalls);
  f.expectIsolated();
});

it("rejects invalid protected contracts before authorization or public invocation", async () => {
  const f = fixture();
  for (const req of [
    request(HISTORICAL, cookie, { documentary_ref: "caller:imposed" }),
    request(HISTORICAL, cookie, { is_founder: true, status: "REGISTERED" }),
    request(HISTORICAL, cookie, { version: 2 }),
    request(HISTORICAL, cookie, {}, { origin: "https://other.invalid" }),
    request(HISTORICAL, cookie, {}, { [HEADER]: "2" }),
    request("unqualified message", cookie, {}, { [HEADER]: "1" }),
  ]) await expectProtected(await f.dispatch(req), 400, { error: "INVALID_REQUEST" });
  const invalidJson = new Request(`${origin}/conversation`, { method: "POST", body: "{", headers: { [HEADER]: "1" } });
  await expectProtected(await f.dispatch(invalidJson), 400, { error: "INVALID_REQUEST" }, "unadmitted");
  expect(f.calls).toEqual([]);
  expect(f.audit).not.toHaveBeenCalled();
  f.expectIsolated();
});

it("keeps the default Worker fail-closed even with a syntactically valid cookie", async () => {
  const waitUntil = vi.fn();
  await expectProtected(await worker.fetch(request(), {} as Env, { waitUntil } as unknown as ExecutionContext),
    503, { error: "SERVICE_UNAVAILABLE" });
  expect(waitUntil).not.toHaveBeenCalled();
});

it("does not send old public continuity with a protected turn or accept private continuity on a later public turn", async () => {
  const f = fixture();
  const headers: Headers[] = [];
  const client = new AnonymousConversationClientV1(async (input, init) => {
    const req = new Request(new URL(String(input), origin), init);
    headers.push(new Headers(req.headers));
    req.headers.set("cookie", cookie);
    const answer = await gateway.fetch(req as Parameters<typeof gateway.fetch>[0], { CORE: { fetch: f.dispatch } });
    if (req.headers.has(HEADER)) answer.headers.set(CONTEXT, "c".repeat(64));
    return answer;
  });
  await client.send("What can PlannerAgent do?");
  expect(await client.send(HISTORICAL)).toMatchObject({ status: "RESPONSE" });
  await client.send("What can PlannerAgent do?");
  expect(headers[1]!.has(ID)).toBe(false);
  expect(headers[1]!.has(CONTEXT)).toBe(false);
  expect(headers[2]!.has(CONTEXT)).toBe(false);
  expect(headers[2]!.get(ID)).not.toBe(headers[0]!.get(ID));
  expect(f.publicCalls).toHaveBeenCalledTimes(2);
});

it("aborts a pending protected response on session reset and discards late completion", async () => {
  const f = fixture();
  let release!: () => void;
  let signal: AbortSignal | null | undefined;
  const client = new AnonymousConversationClientV1(async (input, init) => {
    const req = new Request(new URL(String(input), origin), init);
    req.headers.set("cookie", cookie);
    signal = init?.signal;
    const answer = f.dispatch(req);
    await new Promise<void>(resolve => { release = resolve; });
    return answer;
  });
  const pending = client.send(HISTORICAL);
  client.reset();
  expect(signal?.aborted).toBe(true);
  release();
  await expect(pending).resolves.toEqual({ status: "STALE" });
  f.expectIsolated();
});

it("does not accept public or substituted results for a protected request", async () => {
  let attempt = 0;
  const client = new AnonymousConversationClientV1(async (_input, init) => {
    const { request_id } = JSON.parse(String(init?.body));
    attempt++;
    return Response.json(attempt === 1 ? { version: 1, request_id, posture: "PUBLIC_PRODUCT_ANSWER", text: "public" } : {
      version: 1, request_id, kind: "PROTECTED_DOCUMENTARY", outcome: "CURRENT_FACT",
      current_next_step_candidate_id: "substituted", text: "fake current result",
    });
  });
  await expect(client.send(HISTORICAL)).resolves.toEqual({ status: "FAILURE" });
  await expect(client.send(CURRENT)).resolves.toEqual({ status: "FAILURE" });
});

it("removes completed and pending protected Cockpit turns on the existing identity callback", async () => {
  class Element extends EventTarget {
    readonly dataset: Record<string, string> = {};
    readonly classList = { add() {} };
    readonly children: Element[] = [];
    parentElement?: Element;
    className = "";
    textContent = "";
    value = "";
    setAttribute() {}
    append(...children: Element[]) {
      children.forEach(child => { child.parentElement = this; this.children.push(child); });
    }
    remove() {
      const siblings = this.parentElement?.children;
      if (siblings) siblings.splice(siblings.indexOf(this), 1);
      this.parentElement = undefined;
    }
  }
  const root = new Element();
  const composer = new Element(), message = new Element(), action = new Element();
  const conversation = new Element(), identity = new Element();
  Object.assign(root, { querySelector: (selector: string) => ({
    ".composer": composer, ".conversation": conversation, ".identity-control": identity,
  })[selector] ?? null });
  Object.assign(composer, { querySelector: (selector: string) => selector === "#message" ? message : action });
  Object.assign(conversation, { querySelector: () => null });
  let logout!: () => void;
  vi.doMock("../../../../ui/identity.modal", () => ({
    createIdentityModalV1: (_document: unknown, _identity: unknown, _session: unknown, onSession: (session: unknown) => void) => {
      logout = () => onSession({ status: "ANONYMOUS" });
      return new Element();
    },
  }));
  const f = fixture();
  let protectedRequests = 0;
  let release!: () => void;
  let signal: AbortSignal | null | undefined;
  let deliveredLate = false;
  vi.stubGlobal("document", { querySelector: () => root, createElement: () => new Element() });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input === "/identity/session") return Response.json({ status: "REGISTERED", email: "synthetic@example.invalid", expires_at: expiry });
    if (input === "/sandbox") return new Response(null, { status: 503 });
    expect(input).toBe("/conversation");
    const req = new Request(new URL(input, origin), init);
    req.headers.set("cookie", cookie);
    req.headers.set("cf-connecting-ip", "192.0.2.51");
    const reply = f.dispatch(req);
    if (req.headers.has(HEADER) && ++protectedRequests === 2) {
      signal = init?.signal;
      await new Promise<void>(resolve => { release = resolve; });
      deliveredLate = true;
    }
    return reply;
  });
  try {
    await import("../../../../ui/main");
    await vi.waitFor(() => expect(identity.dataset.accountState).toBe("REGISTERED"));
    const send = (text: string) => {
      message.value = text;
      composer.dispatchEvent(new Event("submit", { cancelable: true }));
    };
    const exchanges = () => conversation.children.find(child => child.className === "conversation-transcript")?.children;
    send("What can PlannerAgent do?");
    await vi.waitFor(() => expect(exchanges()?.[0]?.dataset.exchangeState).toBe("complete"));
    send(HISTORICAL);
    await vi.waitFor(() => expect(exchanges()?.[1]?.dataset.exchangeState).toBe("complete"));
    send(HISTORICAL);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(exchanges()).toHaveLength(3);
    identity.dispatchEvent(new Event("click"));
    logout();
    expect(signal?.aborted).toBe(true);
    expect(exchanges()).toHaveLength(1);
    expect(exchanges()?.[0]?.dataset.protectedDocumentary).toBeUndefined();
    release();
    await vi.waitFor(() => expect(deliveredLate).toBe(true));
    send("What can PlannerAgent do?");
    await vi.waitFor(() => expect(exchanges()?.[1]?.dataset.exchangeState).toBe("complete"));
    expect(exchanges()?.every(({ dataset }) => !dataset.protectedDocumentary)).toBe(true);
  } finally {
    vi.doUnmock("../../../../ui/identity.modal");
    vi.unstubAllGlobals();
  }
});

type StagingRow = Readonly<{
  task_id: string; state_ref: string;
  predecessors?: Readonly<{ complete: boolean; task_ids: readonly string[] }>;
  prerequisites?: Readonly<{ complete: boolean; items: readonly Readonly<{
    ref: string; status: "SATISFIED" | "UNSATISFIED" | "UNKNOWN"; evidence_ref: string;
  }>[] }>;
}>;
const noPredecessors = { complete: true, task_ids: [] };
const noPrerequisites = { complete: true, items: [] };
const readyRow = (task_id: string, extra: Partial<StagingRow> = {}) => ({
  task_id, state_ref: "state:READY", predecessors: noPredecessors, prerequisites: noPrerequisites, ...extra,
});
async function stagingFixture(rows: readonly StagingRow[], options: {
  complete?: boolean; historical?: boolean; expired?: boolean; variant?: Variant; corrupt?: boolean;
} = {}) {
  const f = fixture(options.variant);
  const original = (await f.dependencies.sources.find({
    correlation_id: "request:original", tenant_id: tenant, company_id: company, requested_scope: scope,
  }))[0]!;
  const { profile_digest } = await createOperationalDomainEvidenceProfileV1({
    version: 1, profile_ref: "profile:fixture:dev02", domain_ref: `domain:${scope.domain}`, profile_version: "1",
    supported_subject_kinds: ["PROJECT_ACTIVITY"], relationship_family_ref: "relationships:project",
    evidence_mappings: [{ evidence_kind: "ACTIVITY_STATUS", role: "OBSERVATION", modality: "SNAPSHOT" }],
  });
  const document = JSON.stringify({
    version: 1, source_identity_ref: "origin:fixture", revision_ref: "revision:synthetic:1",
    source_snapshot_ref: "snapshot:fixture", tenant_id: tenant, company_id: company, governed_scope_ref: "project:DEV-02",
    stream_id: "DEV-02", acquired_at: issued, profile_digest,
    activity_coverage_complete: options.complete ?? true,
    rows: rows.map((row, i) => ({ ...row, stream_id: "DEV-02", sheet_id: 42, row_number: i + 2,
      observed_at: issued, effective_from: issued, effective_until: options.expired ? asOf : expiry })),
  });
  const expected_sha256 = createHash("sha256").update(document).digest("hex");
  const retention = await createCanonicalDocumentaryEvidenceRetentionV1({
    tenant_id: tenant, evaluation_scope: original.evaluation_scope, composition: null,
    selected_entries: [{ ...original.retention.entries[0]!, source_document_digest: expected_sha256,
      source_observation_time: options.historical ? { kind: "UNKNOWN" } : { kind: "INSTANT", at: issued } }],
  });
  const admission = { ...original, retention, expected_sha256, retention_id: retention.retention_id };
  const manifest = JSON.stringify({
    version: 1, classification: "SYNTHETIC_STAGING_ONLY", admission, revision_ref: "revision:synthetic:1",
    profile_digest, task_sheet_id: 42, valid_from: issued, valid_until: expiry, historical_only: options.historical ?? false,
  });
  const readManifest = vi.fn(() => manifest);
  const readDocument = vi.fn(() => options.corrupt ? document + " " : document);
  const env = {
    ENVIRONMENT: "staging", POLICIES_DB: f.dependencies.db,
    ACT022_DOCUMENTARY_PROFILE: "DEV02_SYNTHETIC_V1",
    get ACT022_DOCUMENTARY_ADMISSION_V1() { return readManifest(); },
    get ACT022_DOCUMENTARY_BYTES_V1() { return readDocument(); },
  } as unknown as Env;
  const waitUntil = vi.fn();
  const dispatch = (req: Request) => worker.fetch(req, env, { waitUntil } as unknown as ExecutionContext);
  return { f, dispatch, env, readManifest, readDocument, waitUntil, retention_id: retention.retention_id };
}
async function atStagingTime(run: () => Promise<void>) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(asOf));
  const provider = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider forbidden"));
  try {
    await run();
    expect(provider).not.toHaveBeenCalled();
  } finally {
    provider.mockRestore();
    clock.mockRestore();
  }
}

it("binds two live requests at the Worker to the same immutable original retention", async () => atStagingTime(async () => {
  const stage = await stagingFixture([
    readyRow("synthetic-completed", { state_ref: "state:DONE" }),
    readyRow("synthetic-next", { predecessors: { complete: true, task_ids: ["synthetic-completed"] } }),
  ]);
  const fetcher: typeof fetch = (input, init) => {
    const req = new Request(new URL(String(input), origin), init);
    req.headers.set("cookie", cookie);
    return gateway.fetch(req as Parameters<typeof gateway.fetch>[0], { CORE: { fetch: stage.dispatch } });
  };
  const client = new AnonymousConversationClientV1(fetcher);
  const first = await client.send(CURRENT);
  const second = await client.send(CURRENT);
  for (const response of [first, second]) expect(response).toMatchObject({ status: "RESPONSE", response: {
    outcome: "CURRENT_OBSERVATION", current_next_step_candidate_id: "synthetic-next", candidate_reason: "UNIQUE_ELIGIBLE",
    stream_id: "DEV-02", synthetic: true, original_retention_id: stage.retention_id,
  } });
  expect(first).not.toEqual(second);
  expect(stage.waitUntil).not.toHaveBeenCalled();
}));

it.each([
  { name: "attested empty lists", rows: [readyRow("A")], reason: "UNIQUE_ELIGIBLE", candidate: "A" },
  { name: "satisfied external prerequisite", rows: [readyRow("A", {
    prerequisites: { complete: true, items: [{ ref: "check:1", status: "SATISFIED", evidence_ref: "attestation:1" }] },
  })], reason: "UNIQUE_ELIGIBLE", candidate: "A" },
  { name: "unsatisfied external prerequisite", rows: [readyRow("A", {
    prerequisites: { complete: true, items: [{ ref: "check:1", status: "UNSATISFIED", evidence_ref: "attestation:1" }] },
  })], reason: "NO_ELIGIBLE", candidate: null },
  { name: "unknown external prerequisite", rows: [readyRow("A", {
    prerequisites: { complete: true, items: [{ ref: "check:1", status: "UNKNOWN", evidence_ref: "attestation:1" }] },
  })], reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "unknown predecessor list", rows: [readyRow("A", { predecessors: undefined })], reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "incomplete predecessor list", rows: [readyRow("A", {
    predecessors: { complete: false, task_ids: [] },
  })], reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "incomplete dataset coverage", rows: [readyRow("A")], complete: false, reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "outside scope predecessor", rows: [readyRow("A", {
    predecessors: { complete: true, task_ids: ["OUTSIDE"] },
  })], reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "cycle", rows: [readyRow("A", { predecessors: { complete: true, task_ids: ["B"] } }),
    readyRow("B", { predecessors: { complete: true, task_ids: ["A"] } })], reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "contradictory completed predecessor", rows: [
    readyRow("A", { predecessors: { complete: true, task_ids: ["B"] } }),
    readyRow("B", { state_ref: "state:DONE", predecessors: { complete: true, task_ids: ["C"] } }), readyRow("C"),
  ], reason: "INCOMPLETE_EVIDENCE", candidate: null },
  { name: "two eligible activities while their successor remains blocked", rows: [readyRow("A"),
    readyRow("B", { predecessors: { complete: true, task_ids: ["A"] } }), readyRow("C")],
    reason: "AMBIGUOUS", candidate: null },
  { name: "one eligible activity with an unsatisfied successor", rows: [readyRow("A"),
    readyRow("B", { predecessors: { complete: true, task_ids: ["A"] } })], reason: "UNIQUE_ELIGIBLE", candidate: "A" },
] as const)("keeps current observations with $name", async test => atStagingTime(async () => {
  const stage = await stagingFixture(test.rows, { complete: "complete" in test ? test.complete : true });
  await expectProtected(await stage.dispatch(request(CURRENT)), 200, {
    outcome: "CURRENT_OBSERVATION", text: expect.stringContaining("fixture sintetica di staging"),
    current_next_step_candidate_id: test.candidate, candidate_reason: test.reason,
    candidate_evidence_refs: test.candidate ? expect.arrayContaining([expect.stringContaining("/sha256:")]) : [],
  });
}));

it("also returns historical observations with attested provenance in staging", async () => atStagingTime(async () => {
  const stage = await stagingFixture([readyRow("A")], { historical: true });
  await expectProtected(await stage.dispatch(request()), 200, {
    outcome: "HISTORICAL_OBSERVATION", current_next_step_candidate_id: null,
    acquired_at: issued, provenance_refs: expect.arrayContaining([provenance]),
    text: expect.stringContaining("fixture sintetica di staging"),
  });
  await expectProtected(await stage.dispatch(request(CURRENT)), 200, {
    outcome: "ABSTAINED", reason: "HISTORICAL_ONLY", current_next_step_candidate_id: null,
  });
}));

it("abstains from expired documentary effects with authorization still valid", async () => atStagingTime(async () => {
  const stage = await stagingFixture([readyRow("A")], { expired: true });
  await expectProtected(await stage.dispatch(request(CURRENT)), 200, {
    outcome: "ABSTAINED", reason: "CURRENT_UNVERIFIABLE", current_next_step_candidate_id: null,
  });
}));

it.each(["revoked-session", "expired-session", "revoked-proof", "expired-proof", "company"] as const)(
  "applies %s before touching staging admission or bytes", async variant => atStagingTime(async () => {
    const stage = await stagingFixture([readyRow("A")], { variant });
    stage.readManifest.mockClear();
    const response = await stage.dispatch(request(CURRENT));
    expect(response.status).toBe(variant.endsWith("session") ? 401 : 403);
    expect(stage.readManifest).not.toHaveBeenCalled();
    expect(stage.readDocument).not.toHaveBeenCalled();
  }),
);

it("denies digest substitution, keeps staging closed to public routes and leaves production disabled", async () => atStagingTime(async () => {
  const stage = await stagingFixture([readyRow("A")], { corrupt: true });
  await expectProtected(await stage.dispatch(request(CURRENT)), 404, { error: "EVIDENCE_UNAVAILABLE" });
  expect((await stage.dispatch(request("Domanda pubblica"))).status).toBe(404);
  expect((await stage.dispatch(new Request(`${origin}/identity/email/challenge`, { method: "POST" }))).status).toBe(404);
  expect((await stage.dispatch(new Request(`${origin}/analyze`, { method: "POST" }))).status).toBe(404);
  await worker.scheduled({} as ScheduledEvent, stage.env, { waitUntil: stage.waitUntil } as unknown as ExecutionContext);
  stage.readDocument.mockClear();
  stage.readManifest.mockClear();
  const production = Object.create(stage.env) as Env;
  Object.defineProperty(production, "ENVIRONMENT", { value: "production" });
  await expectProtected(await worker.fetch(request(CURRENT), production), 503, { error: "SERVICE_UNAVAILABLE" });
  expect(stage.readManifest).not.toHaveBeenCalled();
  expect(stage.readDocument).not.toHaveBeenCalled();
  expect(stage.waitUntil).not.toHaveBeenCalled();
}));

it("blocks disclosure when the effective proof is replaced during the staging read", async () => atStagingTime(async () => {
  const stage = await stagingFixture([readyRow("A")]);
  const document = stage.readDocument();
  stage.readDocument.mockClear();
  stage.readDocument.mockImplementationOnce(() => {
    stage.f.replaceProof();
    return document;
  });
  await expectProtected(await stage.dispatch(request(CURRENT)), 403, { error: "DENIED" });
  expect(stage.readDocument).toHaveBeenCalledOnce();
}));

it("blocks any substitution of the retained source revision within a staging request", async () => atStagingTime(async () => {
  const stage = await stagingFixture([readyRow("A")]);
  const original = JSON.parse(stage.readManifest());
  stage.readManifest.mockClear();
  stage.readManifest.mockReturnValueOnce(JSON.stringify(original)).mockReturnValueOnce(JSON.stringify({
    ...original, revision_ref: "revision:synthetic:substituted",
  }));
  await expectProtected(await stage.dispatch(request(CURRENT)), 403, { error: "DENIED" });
  expect(stage.readDocument).not.toHaveBeenCalled();
}));
