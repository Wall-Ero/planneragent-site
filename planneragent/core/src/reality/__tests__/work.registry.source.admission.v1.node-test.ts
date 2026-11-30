import { createOperationalEdgeConnector, OPERATIONAL_EDGE_PROFILE } from "../../connectors/generic.operational-edge.adapter";
import { registerConnector } from "../../industrial/system.registry";
import { executeGovernedAcquisitionEvaluationBatchV1 } from "../governed.acquisition.evaluation.batch.v1";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1, type OperationalSignalEvaluationScopeInputV1 } from "../../cockpit/operational.signal.evaluation.scope.v1";
import { createOperationalDomainEvidenceProfileV1 } from "../../cognition/canonical.operational.roles.v1";
import { buildGraphVersionV1, semanticReferenceV1 } from "../../governance/organizational-authority/organizational.authority.runtime.v1";
import { identifier } from "../../operational-identity/contracts/identifiers.v1";
import { D1ParticipationRepository } from "../../operational-identity/participation/participation.persistence.d1";
import { OrganizationalParticipationRuntime } from "../../operational-identity/participation/participation.runtime.v1";
import { D1OperationalIdentityRepositories } from "../../operational-identity/persistence/operational-identity.d1";
import { createCanonicalDocumentaryEvidenceRetentionV1 } from "../canonical.documentary.evidence.retention.v1";
import { classifyGovernedOperationalEvidenceV1, createGovernedOperationalRepresentationV2 } from "../governed.operational.representation.v1";
import { createWorkRegistrySourceAdmissionResolverV1 } from "../work.registry.source.admission.v1";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const sql of databases.splice(0)) sql.close();
  vi.unstubAllGlobals();
});
const issued = "2026-11-29T09:00:00.000Z", at = "2026-11-29T09:15:00.000Z", expiry = "2026-11-29T10:00:00.000Z";
const tenant = identifier("TenantId", "tenant:fixture"), company = identifier("CompanyId", "company:fixture");
const principal = identifier("PrincipalId", "principal:fixture"), member = identifier("MembershipId", "membership:fixture");
const actor = "actor:fixture", binding = "binding:fixture", v1 = "OAG_AUTHORITY_POLICY_V1", v2 = "OAG_AUTHORITY_POLICY_V2";
const context = {
  version: 1, principal_id: principal, membership_id: member, selected_company_id: company, owning_tenant_id: tenant,
  participation_context_id: identifier("ParticipationContextId", "participation:fixture"),
  session_id: identifier("SessionId", "session:fixture"), resolved_at: at,
} as const;
const scope = {
  domain: "project", intents: ["INFORM"], scopes: ["DEV-02"], limits: [],
  team_or_subordinate_actor_ids: [], operational_constraints: [],
} as const;
const migrations = ["0007_oir_track_a_persistence.sql", "0009_oir_participation_runtime.sql", "0028_canonical_organizational_authority.sql",
  "0029_authority_policy_v2_and_effective_proofs.sql"].map(name => readFileSync(`migrations/${name}`, "utf8"));
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function authorityFixture(variant: Partial<{
  missingActor: boolean; missingProof: boolean; transition: "REVOKED" | "SUPERSEDED"; proofId: string;
  proofMember: string; proofTenant: string; proofCompany: string; proofExpires: string; now: string; insufficientScope: boolean;
}> = {}) {
  const sql = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  databases.push(sql);
  // Seed only the OIR/OAG slice. The synthetic root"s upstream ORPA eligibility is outside this fixture.
  for (const migration of migrations) sql.exec(migration);
  const insert = (table: string, ...values: SQLInputValue[]) =>
    sql.prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join(",")})`).run(...values);
  insert("oir_principals", principal, "HUMAN", "ACTIVE", issued);
  insert("oir_companies", company, "ACTIVE", issued);
  insert("oir_tenants", tenant, "ACTIVE", issued);
  insert("oir_tenant_company_ownership", company, tenant, issued, null, "ownership:fixture");
  insert("oir_organization_memberships", member, principal, company, "REQUESTED", issued, "request:fixture", null, null, null, null);
  sql.prepare(`UPDATE oir_organization_memberships SET lifecycle_state='ACTIVE', activated_at=?, activation_reference='activation:fixture' WHERE membership_id=?`).run(issued, member);
  const external = "external:fixture";
  insert("oir_external_authentication_bindings", external, principal, "HUMAN", "fixture", "urn:fixture",
    "subject:fixture", "synthetic", "MULTI_FACTOR", issued, "verification:fixture");
  insert("oir_server_sessions", context.session_id, principal, external, issued, "2026-11-29T11:00:00.000Z",
    "MULTI_FACTOR", "ACTIVE", null, null);
  sql.prepare(`INSERT INTO oir_company_selections
    (company_selection_id, session_id, principal_id, membership_id, company_id, selected_at, selection_reference)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run("selection:fixture", context.session_id, principal, member, company, issued, "selection:fixture");
  const policy = [issued, null, "CURRENT_ORPA_PLATFORM_ONBOARDING_REPRESENTATION", "ONE_QUALIFYING_CURRENT_ROOT",
    "ONE_QUALIFYING_CURRENT_AUTHORITY", 1] as const;
  insert("oag_can_policies", v1, 1, 1, ...policy, "EARLIEST_SOURCE_VALIDITY_AND_CURRENT_STATE", "NO_GRANDFATHERING", "policy:fixture", "[]", null, null);
  insert("oag_can_policies", v2, 2, 2, ...policy, "BOUNDED_BY_POLICY_AND_SOURCE_VALIDITY", "NO_GRANDFATHERING", "policy:fixture", "[]", 3600, v1);
  const bindingRef = semanticReferenceV1("ACTOR_BINDING", binding, {
    version: 1, tenant_id: tenant, binding: {
      version: 1, oag_actor_binding_id: binding, oag_actor_id: actor, principal_id: principal,
      membership_id: member, company_id: company, lifecycle_state: "ACTIVE", bound_at: issued, binding_reference: "oir:fixture",
    }, effective_from: issued, policy_id: v1, causal_references: [],
  });
  const root = "root:fixture", responsibility = "responsibility:fixture", chain = "chain:fixture", declaration = "declaration:fixture";
  const graph = buildGraphVersionV1({
    version: 1, tenant_id: tenant, company_id: company, policy_id: v2, effective_from: issued, correlation_id: "graph:fixture",
    causal_references: [], state_references: [bindingRef, semanticReferenceV1("ROOT", root, root),
      semanticReferenceV1("RESPONSIBILITY", responsibility, responsibility), semanticReferenceV1("CONFIRMATION", chain, chain)],
  });
  const effectiveScope = variant.insufficientScope ? { ...scope, scopes: ["DEV-03"] } : scope;
  const graphId = graph.graph_version_id, scopeJson = JSON.stringify(effectiveScope);
  insert("oag_can_graph_versions", graphId, tenant, company, v2, graph.graph_digest, issued, "graph:fixture", "[]");
  for (const ref of graph.state_references) {
    insert("oag_can_graph_references", graphId, ref.kind, ref.identity, ref.semantic_digest);
  }
  if (!variant.missingActor) insert("oag_can_actor_bindings", binding, 1, actor, principal, member, tenant, company, issued, v1, "oir:fixture", "[]");
  insert("oag_can_roots", root, tenant, company, actor, binding, principal, member, scope.domain, scopeJson, issued, null,
    "eligibility:fixture", "authority:fixture", "legal:fixture", "company-binding:fixture", v1, graphId, "[]");
  insert("oag_can_responsibilities", responsibility, declaration, tenant, company, actor, scopeJson, issued, null, "ACTIVE", chain, v1, "[]");
  insert("oag_can_confirmation_chains", chain, actor, tenant, company, declaration, "[]", scopeJson, graphId, root, actor,
    responsibility, v1, issued, null, "[]", "[]");
  if (variant.transition) insert("oag_can_transitions", "transition:fixture", "ROOT", root, variant.transition, null, at, "revocation:fixture", "[]");
  // A pre-existing synthetic proof row is seeded without calling the runtime issuance path.
  const causes = [chain, graphId, responsibility, root].sort();
  const semantic = {
    authority_source_class: "ORGANIZATIONAL_OPERATIONAL_AUTHORITY", authority_basis: "DIRECT", oag_actor_id: actor,
    oag_actor_binding_id: binding, principal_id: principal, membership_id: member, tenant_id: tenant, company_id: company,
    root_reference: root, responsibility_references: [responsibility], declaration_version_ids: [declaration],
    confirmation_chain_id: chain, confirmation_chain_references: [chain], graph_version: graphId, graph_digest: graph.graph_digest,
    delegation_references: [], effective_scope: effectiveScope, policy_id: v2, policy_version: v2, policy_numeric_version: 2,
    issued_at: issued, expires_at: expiry, eligibility_state: "ELIGIBLE", invalidation_reasons: [],
    correlation_id: "proof:fixture", causal_references: causes,
  };
  const proofId = `oag-authority-proof:sha256:${hash(semantic)}`;
  if (!variant.missingProof) {
    insert("oag_can_authority_proofs", variant.proofId ?? proofId, 1, hash({ authority_proof_id: proofId, ...semantic }),
      semantic.authority_source_class, "DIRECT", actor, binding, principal, variant.proofMember ?? member,
      variant.proofTenant ?? tenant, variant.proofCompany ?? company, root, JSON.stringify([responsibility]),
      JSON.stringify([declaration]), chain, "[]", graphId, graph.graph_digest, v2, 2, scopeJson, issued,
      variant.proofExpires ?? expiry, "ELIGIBLE", "[]", semantic.correlation_id, JSON.stringify(causes));
  }
  sql.exec("PRAGMA foreign_keys=ON");
  const db = {
    prepare(query: string) {
      const statement = sql.prepare(query);
      const bind = (...args: SQLInputValue[]) => ({
        first: async () => statement.get(...args) ?? null, all: async () => ({ results: statement.all(...args) }),
        run: async () => {
          assert.match(query, /^INSERT INTO (?:oag_can_authority_proof_audit_events |oir_participation_audit_events\s)/u);
          return statement.run(...args);
        },
      });
      return { ...bind(), bind };
    },
  } as unknown as D1Database;
  let sequence = 0;
  return { db, sql, nextId: () => ++sequence };
}

const source = "work-registry:fixture";
const perimeter = "project:DEV-02";
const connector = {
  connectorId: "operational-edge-production-rest", identityId: "connector-identity:operational-edge-production-rest", credentialReference: "secret://test/offline",
};
const workload = { workloadId: "fixture:workload", tenantId: tenant, authenticationEvidence: "fixture" };
const cutoff = "2026-11-29T09:13:00.000Z";
const acquired = "2026-11-29T09:12:00.000Z";
const observed = "2026-11-29T09:05:00.000Z";
const task = {
  task_id: "ACT-013", stream_id: "DEV-02", state_ref: "state:READY", sheet_id: 42, row_number: 14,
  observed_at: observed, effective_from: observed, effective_until: expiry,
};
type Options = NonNullable<Parameters<typeof authorityFixture>[0]> & {
  n?: number;
  scopeType?: "ENTITY" | "PATH";
  requestCompany?: string;
  requestDomain?: string;
  snapshot?: Record<string, unknown>;
  rows?: unknown[];
  historical?: boolean;
};

async function setup(options: Options = {}, authority = authorityFixture(options)) {
  const n = options.n ?? 1, now = options.now ?? at;
  const requestId = identifier("CorrelationId", `request:fixture:${n}`);
  const admissionRef = `admission:fixture:${n}`, documentaryRef = `document:fixture:${n}`;
  const source_snapshot_ref = `snapshot:fixture:${n}`, revision_ref = `revision:fixture:${n}`;
  const reference = { source_snapshot_ref, source_identity_ref: source, revision_ref };
  const profile = await createOperationalDomainEvidenceProfileV1({
    version: 1, profile_ref: "profile:project", domain_ref: "domain:project", profile_version: "1",
    supported_subject_kinds: ["PROJECT_ACTIVITY"], relationship_family_ref: "relationships:project",
    evidence_mappings: [{ evidence_kind: "ACTIVITY_STATUS", role: "OBSERVATION", modality: "SNAPSHOT" }],
  });
  const representation = await createGovernedOperationalRepresentationV2({
    version: 2, representation_ref: "representation:fixture:dev02", tenant_id: tenant, company_id: company,
    domain_ref: profile.domain_ref, governed_scope_ref: perimeter, source_binding_ref: connector.identityId,
    source_identity_ref: source, profile_digest: profile.profile_digest, refresh_policy_ref: "refresh:fixture",
    provenance_refs: ["source:fixture"], causal_lineage_refs: ["lineage:fixture"],
  });
  const scopeInput = {
    version: 1, scope_type: options.scopeType ?? "REQUEST_DATASET", request_id: requestId,
    company_id: options.requestCompany ?? company, domain: options.requestDomain ?? scope.domain,
    evidence_selection_ref: admissionRef, source_snapshot_ref,
    ...(options.scopeType === "ENTITY" ? { entity: { entity_type: "ORDER", entity_ref: "entity:fixture" } } : {}),
    ...(options.scopeType === "PATH" ? { path: { subgraph_ref: "graph:fixture", seed_refs: ["seed:fixture"] } } : {}),
  } satisfies OperationalSignalEvaluationScopeInputV1;
  const evaluation = await bindOperationalSignalsToScopeV1({
    scope: await createOperationalSignalEvaluationScopeV1(scopeInput),
    request_id: requestId, company_id: scopeInput.company_id, evidence_as_of: cutoff, evaluated_at: now,
  });
  const document = {
    version: 1, ...reference, tenant_id: tenant, company_id: company, governed_scope_ref: perimeter,
    profile_digest: profile.profile_digest, stream_id: "DEV-02", acquired_at: acquired,
    rows: options.rows ?? [task], ...options.snapshot,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(document));
  const digest = createHash("sha256").update(bytes).digest("hex");
  const introduction = classifyGovernedOperationalEvidenceV1({
    version: 1, evidence_ref: documentaryRef, evidence_kind: "DOCUMENT",
    provenance_refs: ["capture:fixture"], causal_lineage_refs: ["lineage:fixture"],
  });
  assert.equal(introduction.introduction_mode, "REQUEST_BOUND_AD_HOC");
  if (introduction.introduction_mode !== "REQUEST_BOUND_AD_HOC") throw new Error("fixture");
  const retention = await createCanonicalDocumentaryEvidenceRetentionV1({
    tenant_id: tenant, evaluation_scope: evaluation, composition: null, selected_entries: [{
      documentary_ref: documentaryRef, introduction, source_document_digest: digest, original_source_identity_ref: source,
      source_observation_time: options.historical ? { kind: "UNKNOWN" } : { kind: "INSTANT", at: observed },
      documentary_acquired_at: acquired,
    }],
  });
  const admission = {
    ...reference, admission_ref: admissionRef, documentary_ref: documentaryRef, expected_sha256: digest,
    representation_id: representation.representation_id, governed_scope_ref: perimeter,
    tenant_id: tenant, company_id: company, profile_digest: profile.profile_digest,
    lifecycle: "ACTIVE" as const, valid_from: issued, valid_until: expiry,
    historical_only: options.historical ?? false, task_sheet_id: task.sheet_id, retention_id: retention.retention_id, retention,
  };
  type SourceLookup = Parameters<typeof createWorkRegistrySourceAdmissionResolverV1>[1]["sources"]["find"];
  const find = vi.fn<SourceLookup>(async () => [admission]);
  const read = vi.fn(async () => bytes);
  const authenticateWorkload = vi.fn(async () => ({
    workloadId: workload.workloadId, tenantId: tenant, authenticationId: "auth:fixture",
  } as { workloadId: string; tenantId: string; authenticationId: string } | null));
  const authorizeConnectorUse = vi.fn(async () => true);
  const resolveConnectorCredential = vi.fn(async () => ({ credentialReference: connector.credentialReference, secret: "fixture" }));
  const identities = new D1OperationalIdentityRepositories(authority.db);
  const participationRuntime = new OrganizationalParticipationRuntime({
    sessions: identities.sessions, principals: identities.principals,
    participation: new D1ParticipationRepository(authority.db),
    ids: {
      participationContextId: () => context.participation_context_id,
      participationAuditEventId: () => `audit:participation:${authority.nextId()}`,
      companySelectionId: () => `selection:${authority.nextId()}`,
    },
    now: () => now,
  }, { executing_component: "fixture:work-registry" });
  const fetch = vi.fn(() => { throw new Error("connector unexpectedly invoked"); });
  vi.stubGlobal("fetch", fetch);
  const dependencies = {
    db: authority.db, participation: participationRuntime, now: () => now,
    access: { authenticateWorkload, authorizeConnectorUse, resolveConnectorCredential },
    sources: { mode: "SYNTHETIC_OFFLINE_ONLY" as const, find, read },
  };
  const configuration = {
    representation, profile, connector, workload_id: workload.workloadId, requested_scope: scope,
    evidence_kind: "ACTIVITY_STATUS", dimension_ref: "dimension:activity-status", operational_state_ref: "state-dimension:reported",
    allowed_state_refs: ["state:READY", "state:DONE"],
  };
  const request = {
    participation: { version: 1 as const, session_id: context.session_id, correlation_id: requestId, causal_references: [] },
    evaluation, workload, acquisition_context_ref: `acquisition:fixture:${n}`,
  };
  const resolve = () => createWorkRegistrySourceAdmissionResolverV1(configuration, dependencies)(request);
  return { resolve, admission, dependencies, find, read, fetch, authenticateWorkload, authorizeConnectorUse,
    resolveConnectorCredential, configuration, request, authority, bytes };
}

it("revalidates persisted evidence in a new resolver and gives two revisions the same representation and Task identity", async () => {
  const first = await setup();
  const one = await first.resolve();
  const reopened = await first.resolve();
  const second = await setup({ n: 2, rows: [{ ...task, state_ref: "state:DONE", row_number: 15 }] }, first.authority);
  const two = await second.resolve();
  assert.ok(one?.binding && reopened?.binding && two?.binding);
  expect(first.find).toHaveBeenCalledTimes(8);
  expect(first.read).toHaveBeenCalledTimes(2);
  expect(one.binding.binding_ref).toBe(reopened.binding.binding_ref);
  expect(one.binding).not.toBe(reopened.binding);
  expect(one.binding.representation.representation_id).toBe(two.binding.representation.representation_id);
  expect(one.binding.request_id).not.toBe(two.binding.request_id);
  expect(one.revision_ref).not.toBe(two.revision_ref);
  expect(one.source_snapshot_ref).not.toBe(two.source_snapshot_ref);
  expect(one.rows[0].subject_id).toBe(two.rows[0].subject_id);
  expect(one.rows[0].source_row_ref).toMatch(/\/42\/14$/u);
  expect(two.rows[0]).toMatchObject({ task_id: "ACT-013", stream_id: "DEV-02", state_ref: "state:DONE" });
  expect(one).toMatchObject({ observational_only: true, grants_authority: false, grants_execution: false });
  expect(JSON.stringify(one)).not.toContain(connector.credentialReference);
  expect(first.authority.sql.prepare("SELECT count(*) AS count FROM oag_can_authority_proofs").get()?.count).toBe(1);
  expect(first.authority.sql.prepare("SELECT count(*) AS count FROM oag_can_authority_proof_audit_events").get()?.count).toBe(0);
  expect(first.authority.sql.prepare("SELECT count(*) AS count FROM oir_participation_audit_events").get()?.count).toBeGreaterThan(0);
  expect(first.fetch).not.toHaveBeenCalled();
  expect(second.fetch).not.toHaveBeenCalled();
});

it.each([
  ["missing actor", { missingActor: true }], ["missing proof", { missingProof: true }],
  ["expired proof", { now: expiry }], ["revoked authority", { transition: "REVOKED" }],
  ["superseded authority", { transition: "SUPERSEDED" }], ["substituted proof", { proofId: "proof:other" }],
  ["incompatible membership", { proofMember: "membership:other" }],
  ["incompatible tenant", { proofTenant: "tenant:other" }], ["incompatible company", { proofCompany: "company:other" }],
  ["OAG scope insufficient", { insufficientScope: true }],
  ["outside authorized domain", { requestDomain: "outside" }], ["outside company", { requestCompany: "company:other" }],
  ["ENTITY scope", { scopeType: "ENTITY" }], ["PATH scope", { scopeType: "PATH" }],
] satisfies [string, Options][])("denies %s before lookup", async (_reason, options) => {
  const f = await setup(options);
  expect(await f.resolve()).toBeNull();
  expect(f.find).not.toHaveBeenCalled();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

it("denies an unverified OIR session before any lookup", async () => {
  const f = await setup();
  f.authority.sql.prepare(`UPDATE oir_server_sessions SET lifecycle_state='REVOKED', revocation_reference='fixture'`).run();
  expect(await f.resolve()).toBeNull();
  expect(f.find).not.toHaveBeenCalled();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

it.each(["workload", "tenant", "authorization", "credential"] as const)("denies incompatible %s before reading bytes", async kind => {
  const f = await setup();
  if (kind === "workload") f.authenticateWorkload.mockResolvedValueOnce({ ...workload, workloadId: "workload:other", authenticationId: "auth:fixture" });
  if (kind === "tenant") f.authenticateWorkload.mockResolvedValueOnce({ ...workload, tenantId: "tenant:other", authenticationId: "auth:fixture" });
  if (kind === "authorization") f.authorizeConnectorUse.mockResolvedValueOnce(false);
  if (kind === "credential") f.resolveConnectorCredential.mockResolvedValueOnce({ credentialReference: "credential:other", secret: "fixture" });
  expect(await f.resolve()).toBeNull();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

it.each([
  ["missing", []], ["multiple", [{}, {}]], ["revoked", [{ lifecycle: "REVOKED" }]],
  ["expired", [{ valid_until: at }]], ["source", [{ source_identity_ref: "source:other" }]],
  ["tenant", [{ tenant_id: "tenant:other" }]], ["company", [{ company_id: "company:other" }]],
  ["perimeter", [{ governed_scope_ref: "project:other" }]], ["profile", [{ profile_digest: "a".repeat(64) }]],
  ["snapshot", [{ source_snapshot_ref: "snapshot:other" }]], ["expected digest", [{ expected_sha256: "f".repeat(64) }]],
] as const)("denies %s admission before reading bytes", async (_reason, entries) => {
  const f = await setup();
  f.find.mockResolvedValueOnce(entries.map(entry => ({ ...f.admission, ...entry })));
  expect(await f.resolve()).toBeNull();
  expect(f.find).toHaveBeenCalledTimes(1);
  expect(f.read).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

it.each([
  ["revision substitution", { snapshot: { revision_ref: "revision:other" } }],
  ["snapshot substitution", { snapshot: { source_snapshot_ref: "snapshot:other" } }],
  ["wrong stream", { rows: [{ ...task, stream_id: "DEV-03" }] }],
  ["stream used as task", { rows: [{ ...task, task_id: "DEV-02" }] }],
  ["duplicate tasks", { rows: [task, { ...task, row_number: 15 }] }],
  ["duplicate provenance", { rows: [task, { ...task, task_id: "ACT-014" }] }],
  ["non-admitted sheet", { rows: [{ ...task, sheet_id: 43 }] }],
  ["missing row provenance", { rows: [{ ...task, row_number: undefined }] }],
  ["unmapped state", { rows: [{ ...task, state_ref: "state:other" }] }],
  ["observation newer than capture", { rows: [{ ...task, observed_at: expiry }] }],
  ["inverted effective interval", { rows: [{ ...task, effective_from: expiry, effective_until: issued }] }],
] satisfies [string, Options][])("rejects authenticated bytes with %s", async (_reason, options) => {
  const f = await setup(options);
  expect(await f.resolve()).toBeNull();
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.fetch).not.toHaveBeenCalled();
});

it("rejects tampered bytes against the retained digest", async () => {
  const f = await setup();
  f.read.mockResolvedValueOnce(new TextEncoder().encode("{}"));
  expect(await f.resolve()).toBeNull();
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(f.fetch).not.toHaveBeenCalled();
});

it.each([
  { historical: true },
  { rows: [{ ...task, observed_at: undefined, effective_from: undefined, effective_until: undefined }] },
  { rows: [{ ...task, effective_from: undefined, effective_until: undefined }] },
  { rows: [{ ...task, effective_until: cutoff }] },
  { rows: [{ ...task, effective_until: at }] },
] satisfies Options[])("retains documentary evidence without a state binding for %j", async options => {
  const f = await setup(options);
  expect(await f.resolve()).toMatchObject({ outcome: "DOCUMENTARY_ONLY", binding: null, grants_authority: false, grants_execution: false });
  expect(f.fetch).not.toHaveBeenCalled();
});

let serveFixture: typeof fetch;
let edgeClock: number;
function workRegistryBatch(f: Awaited<ReturnType<typeof setup>>, onMethod: (method: string) => void = () => {}) {
  edgeClock = Date.parse(at);
  const methods: string[] = [];
  if (!serveFixture) {
    registerConnector(createOperationalEdgeConnector({
      profile: OPERATIONAL_EDGE_PROFILE, profileVersion: "1", baseUrl: "https://work-registry.invalid",
      observationsPath: "/observations", tenantId: tenant, companyId: company, ownerId: "owner:fixture",
      sourceSystem: source, sourceRegion: "EU", credentialReference: connector.credentialReference,
      authenticationProfile: "BEARER_TOKEN_V1", requestTimeoutMs: 1000,
    }, { fetch: (input, init) => serveFixture(input, init), now: () => edgeClock }));
  }
  // A per-run fetch returns the admitted raw Work Registry snapshot, not JSON reconstructed from its rows.
  serveFixture = async (_input, init) => {
    const method = init?.method ?? "";
    methods.push(method);
    onMethod(method);
    edgeClock += 5;
    return method === "HEAD" ? new Response(null, { status: 204 }) :
      new Response(Uint8Array.from(f.bytes), { headers: { "content-type": "application/json" } });
  };
  const { evaluation, acquisition_context_ref: contextId } = f.request;
  const run = () => executeGovernedAcquisitionEvaluationBatchV1({
    version: 1, tenant_id: tenant, company_id: company, request_id: evaluation.scope.request_id,
    evaluation_scope: evaluation, evidence_as_of: evaluation.evidence_as_of,
    evidence_selection_ref: evaluation.scope.evidence_selection_ref, source_snapshot_ref: evaluation.scope.source_snapshot_ref,
    temporal_bindings: [], representation_relationships: [], coverage: [],
    acquisitions: [{ version: 1, acquisition_id: contextId, representation: f.configuration.representation, fact_bindings: [],
      execution: { capability_id: "read_edge_observations", payload: {}, workload_identity: workload, data_access_context: {
        contextId, tenantId: tenant, targetTenantId: tenant, sourceSystem: source, sourceRegion: "EU", targetRegion: "EU",
        runtimeLocality: "TENANT_LOCAL", encryptionDomain: "EXECUTION_MEMORY",
        transportEvidence: { contextId, connectorIdentityId: connector.identityId, scheme: "HTTPS", secure: true },
        encryptionEvidence: { contextId, connectorIdentityId: connector.identityId, domain: "EXECUTION_MEMORY", encryptedAtRest: true, encryptedInTransit: true },
      } },
    }],
  }, {
    access_services: f.dependencies.access, adapter_options: { now: () => edgeClock },
    persistent_scope_resolver: createWorkRegistrySourceAdmissionResolverV1(f.configuration, {
      ...f.dependencies, now: () => new Date(edgeClock).toISOString(),
    }).forAcquisition(f.request),
  });
  return { run, methods };
}

it("binds the independently retained original byte digest to normalized rows and the completed receipt", async () => {
  const f = await setup({ rows: [{ ...task, effective_from: issued }] });
  const previous = JSON.stringify(f.admission.retention);
  const { run, methods } = workRegistryBatch(f);
  const result = await run();
  const receipt = result.adapter_execution_evidence[0];
  expect(receipt.byte_digest).toBe(f.admission.expected_sha256);
  expect(receipt.derivation).toMatchObject({ normalization_ref: "work-registry-source-admission:v1", normalized_digest: expect.stringMatching(/^[a-f0-9]{64}$/u) });
  expect(receipt.derivation?.normalized_digest).not.toBe(receipt.byte_digest);
  expect(receipt.revision_ref).toBe(f.admission.revision_ref);
  expect(receipt.acquired_at).not.toBe(acquired);
  expect(result.canonical_reality.structured_evidence[0].structured_observation).toMatchObject({
    observed_at: observed, effective_from: issued, effective_until: expiry,
  });
  expect(methods).toEqual(["HEAD", "GET"]);
  expect(JSON.stringify(f.admission.retention)).toBe(previous);
  expect(f.read).not.toHaveBeenCalled();
});

it.each(["HEAD", "GET"] as const)("revalidates the real OAG proof after %s", async method => {
  const f = await setup();
  const { run, methods } = workRegistryBatch(f, observedMethod => {
    if (method !== observedMethod) return;
    f.authority.sql.prepare("INSERT INTO oag_can_transitions VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "transition:live-fixture", "ROOT", "root:fixture", "REVOKED", null, at, "revocation:fixture", "[]");
  });
  await expect(run()).rejects.toThrow("GOVERNED_ACQUISITION_ADAPTER_FAILED");
  expect(methods).toEqual(method === "HEAD" ? ["HEAD"] : ["HEAD", "GET"]);
});

it.each([{ missingProof: true }, { historical: true }] as const)("denies an inadmissible source before Edge I/O %j", async options => {
  const f = await setup(options);
  const { run, methods } = workRegistryBatch(f);
  await expect(run()).rejects.toThrow("IORS_PERSISTENT_SCOPE_REQUIRED");
  expect(methods).toEqual([]);
  if ("missingProof" in options) expect(f.find).not.toHaveBeenCalled();
});
