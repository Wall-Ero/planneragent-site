import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
  buildGraphVersionV1,
  EffectiveOperationalAuthorityProofRuntimeV1,
  organizationalAuthorityPolicyV2,
  semanticReferenceV1,
  type AuthorityProofCandidateV1,
  type CanonicalEffectiveOperationalAuthorityProofV1,
  type EffectiveAuthorityProofStoreV1,
} from "../../src/governance/organizational-authority";
import { identifier } from "../../src/operational-identity/contracts/identifiers.v1";
import type { ServerSessionV1 } from "../../src/operational-identity/contracts/track-a.v1";
import type { CompanySelectionRecord } from "../../src/operational-identity/participation/participation.persistence.d1";
import type { ParticipationRuntimeDependencies } from "../../src/operational-identity/participation/participation.runtime.v1";
import {
  createCanonicalDocumentaryEvidenceRetentionV1, type CanonicalDocumentaryEvidenceRetentionV1,
} from "../../src/reality/canonical.documentary.evidence.retention.v1";
import { readSnapshotV1 } from "./snapshot.v1";
import {
  evaluateF1OfflineV1, OFFLINE_READ_SCOPE_V1, type OfflineAdmissionV1, type OfflineRequestV1,
} from "./evaluate.v1";

import {
  createHistoricalProcessFiles, createSyntheticHistoricalZip, runHistoricalProcess,
  historicalDigest, historicalEvaluationContext, historicalProcessIdentity,
  historicalProfile, originalHistoricalIdentity, originalHistoricalSource, preflightOriginalHistoricalSource,
  readHistoricalSource, retrieveHistoricalProcessResult, type HistoricalSource,
} from "./historical.retention.process.fixture.v1";

const principal = identifier("PrincipalId", "synthetic:f1:founder");
const member = identifier("PrincipalId", "synthetic:f1:registered");
const company = identifier("CompanyId", "synthetic:f1:company");
const tenant = identifier("TenantId", "synthetic:f1:tenant");
const membership = identifier("MembershipId", "synthetic:f1:membership");
const sessionId = identifier("SessionId", "synthetic:f1:session");
const actor = identifier("OagActorId", "synthetic:f1:actor");
const requestId = identifier("CorrelationId", "synthetic:f1:request");
const at = "2026-11-27T15:00:00.000Z";
const retrievalAt = "2026-11-27T15:00:01.000Z";
const since = "2026-11-27T14:00:00.000Z";
const request: OfflineRequestV1 = {
  request_id: requestId, company_id: company, tenant_id: tenant, scope: "DEV-02", question: "HISTORICAL_STATUS",
};
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing offline qualification input: ${name}`);
  return value;
}

type AuthorityFixtureOptions = Readonly<{
  proofs?: readonly CanonicalEffectiveOperationalAuthorityProofV1[];
  revoked?: boolean;
  persist?: EffectiveAuthorityProofStoreV1["persist"];
}>;

function authorityStore(options: AuthorityFixtureOptions = {}) {
  const proofRows = new Map<string, CanonicalEffectiveOperationalAuthorityProofV1>();
  const policy = organizationalAuthorityPolicyV2(since, requestId);
  const v1 = "OAG_AUTHORITY_POLICY_V1" as const;
  const common = { version: 1, tenant_id: tenant, effective_from: since, policy_id: v1, causal_references: [] } as const;
  const scope = OFFLINE_READ_SCOPE_V1;
  const candidate: AuthorityProofCandidateV1 = {
    authority_basis: "DIRECT",
    binding: { ...common, binding: {
      version: 1, oag_actor_binding_id: identifier("OagActorBindingId", "synthetic:f1:binding"),
      oag_actor_id: actor, principal_id: principal, membership_id: membership, company_id: company,
      lifecycle_state: "ACTIVE", bound_at: since, binding_reference: "synthetic:f1:oir",
    } },
    root: {
      ...common, root_id: "synthetic:f1:root", company_id: company, oag_actor_id: actor,
      actor_binding_id: "synthetic:f1:binding", principal_id: principal, membership_id: membership,
      domain: scope.domain, permitted_scope: scope, bootstrap_eligibility_id: "synthetic:f1:eligibility",
      bootstrap_authority_id: "synthetic:f1:bootstrap", legal_entity_id: "synthetic:f1:legal",
      company_binding_id: "synthetic:f1:company-binding", graph_version_id: "synthetic:f1:original-graph",
    },
    responsibility: {
      ...common, company_id: company, responsibility_id: "synthetic:f1:responsibility",
      declaration_version_id: "synthetic:f1:declaration", subject_actor_id: actor,
      lifecycle_state: "ACTIVE", confirmation_chain_id: "synthetic:f1:confirmation", scope,
    },
    confirmation: {
      ...common, authority_source_id: "synthetic:f1:root", authority_source_actor_id: "synthetic:f1:supervisor",
      subject_fact_id: "synthetic:f1:responsibility", evidence_references: ["synthetic:f1:confirmation-evidence"],
      chain: {
        version: 1, confirmation_chain_id: identifier("ConfirmationChainId", "synthetic:f1:confirmation"),
        subject_actor_id: actor, tenant_id: tenant, company_id: company,
        declaration_version_id: identifier("DeclarationVersionId", "synthetic:f1:declaration"),
        steps: [{
          ordinal: 1, confirmation_decision_id: identifier("ConfirmationDecisionId", "synthetic:f1:decision"),
          confirming_actor_id: identifier("OagActorId", "synthetic:f1:supervisor"),
          confirmed_scope: scope,
        }],
        terminal_scope: scope, graph_version: identifier("OagGraphVersionId", "synthetic:f1:original-graph"),
        policy_version: identifier("PolicyVersionId", v1), completed_at: since,
      },
    },
  };
  const { binding, root, responsibility, confirmation } = candidate;
  const graph = buildGraphVersionV1({
    version: 1, tenant_id: tenant, company_id: company, policy_id: policy.policy_id,
    state_references: [
      semanticReferenceV1("ACTOR_BINDING", binding.binding.oag_actor_binding_id, binding),
      semanticReferenceV1("ROOT", root.root_id, root),
      semanticReferenceV1("RESPONSIBILITY", responsibility.responsibility_id, responsibility),
      semanticReferenceV1("CONFIRMATION", confirmation.chain.confirmation_chain_id, confirmation),
    ],
    effective_from: since, correlation_id: requestId, causal_references: [],
  });
  const store: EffectiveAuthorityProofStoreV1 = {
    async loadCurrentState() {
      return {
        policy, graph, principal_state: "ACTIVE", membership_state: "ACTIVE",
        binding_current: true, candidates: options.revoked ? [] : [candidate],
      };
    },
    async persist(proof) {
      if (options.persist) return options.persist(proof);
      proofRows.set(proof.authority_proof_id, proof);
      return "CREATED";
    },
    async find() { return options.proofs ? [...options.proofs] : [...proofRows.values()]; },
    audit: vi.fn(async () => {}),
  };
  return store;
}

type HistoricalFixtureOptions = Readonly<{
  source: HistoricalSource;
  authority: AuthorityFixtureOptions;
  clock?: string;
}>;

async function fixture(sessionOverrides: Partial<ServerSessionV1> = {}, historical?: HistoricalFixtureOptions) {
  const session: ServerSessionV1 = {
    version: 1, session_id: sessionId, principal_id: principal, issued_at: since,
    expires_at: "2026-11-27T16:00:00.000Z", lifecycle_state: "ACTIVE",
    external_authentication_identity_id: identifier("ExternalAuthenticationIdentityId", "synthetic:f1:email"),
    assurance: "MULTI_FACTOR", ...sessionOverrides,
  };
  let sequence = 0;
  const selections = new Map<string, CompanySelectionRecord>();
  const identity: ParticipationRuntimeDependencies = {
    now: () => historical?.clock ?? at,
    sessions: {
      async find(id) { return id === sessionId ? session : null; },
      create: vi.fn(), rotate: vi.fn(), logout: vi.fn(), revoke: vi.fn(), expire: vi.fn(),
    },
    principals: {
      async find(id) {
        return [principal, member].includes(id)
          ? { version: 1, principal_id: id, lifecycle_state: "ACTIVE", actor_kind: "HUMAN", created_at: since }
          : null;
      },
      create: vi.fn(), setLifecycle: vi.fn(),
    },
    participation: {
      async membershipsForPrincipal(id) {
        return [{ membership_id: membership, principal_id: id, company_id: company, lifecycle_state: "ACTIVE", state_version: since }];
      },
      membershipById: vi.fn(),
      async currentOwnerships() { return [{ company_id: company, tenant_id: tenant, ownership_reference: "synthetic:f1:ownership" }]; },
      async rolePermissions() { return []; },
      async latestSelection(id) { return selections.get(id) ?? null; },
      async select(selection) {
        const record = { ...selection, invalidated_at: null, invalidation_reason: null };
        selections.set(record.session_id, record);
        return record;
      },
      appendAudit: vi.fn(),
    },
    ids: {
      participationContextId: () => identifier("ParticipationContextId", `synthetic:f1:participation:${++sequence}`),
      companySelectionId: () => `synthetic:f1:selection:${++sequence}`,
      participationAuditEventId: () => `synthetic:f1:audit:${++sequence}`,
    },
  };
  const authority = authorityStore(historical?.authority);
  if (historical?.authority.proofs === undefined) await new EffectiveOperationalAuthorityProofRuntimeV1(authority).issueEffectiveOperationalAuthorityProofV1({
    version: 1, oag_actor_id: actor, principal_id: principal, tenant_id: tenant, company_id: company,
    requested_domain: OFFLINE_READ_SCOPE_V1.domain, requested_scope: OFFLINE_READ_SCOPE_V1,
    as_of: new Date(Date.parse(at) - 1000).toISOString(), correlation_id: requestId, causal_references: [],
  });
  const admission: OfflineAdmissionV1 = {
    mode: "SYNTHETIC_OFFLINE_ONLY", reference: "synthetic:f1:documentary-admission",
    tenant_id: tenant, company_id: company, scope: "DEV-02",
    zip_sha256: historical?.source.zip_sha256 ?? requiredEnv("F1_OFFLINE_ZIP_SHA256"),
    capture_sha256: historical?.source.capture_sha256 ?? requiredEnv("F1_OFFLINE_CAPTURE_SHA256"),
  };
  const readZip = () => historical ? readHistoricalSource(historical.source) : readFile(requiredEnv("F1_OFFLINE_ZIP"));
  const retained = new Map<string, CanonicalDocumentaryEvidenceRetentionV1>();
  const dependencies = {
    identity, authority,
    actorForPrincipal: (id: string) => id === principal ? actor : undefined,
    findAdmission: vi.fn(async (): Promise<OfflineAdmissionV1 | null> => admission),
    readSource: vi.fn(async (): Promise<Uint8Array | null> => readZip()),
    retention: {
      save: vi.fn(async (value: CanonicalDocumentaryEvidenceRetentionV1) => {
        retained.set(value.retention_id, structuredClone(value));
        return value.retention_id;
      }),
      find: vi.fn(async (id: string) => retained.get(id) ?? null),
    },
  };
  return {
    admission, dependencies, readZip,
    run: (query = request, id = sessionId) => evaluateF1OfflineV1(dependencies, id, query),
  };
}

const inert = { grants_authority: false, grants_execution: false, current_next_step_candidate_id: null };
const denial = { ...inert, outcome: "DENIED", interpretation_only: true, requester_content_non_authoritative: true };

function replaceArtifact(files: Record<string, Uint8Array>, name: string, value: Uint8Array) {
  files[name] = value;
  files["SHA256SUMS.txt"] = encode(decode(files["SHA256SUMS.txt"]!).split("\n").map(line =>
    line.slice(66) === name ? `${digest(value)}  ${name}` : line).join("\n"));
}

// Keep Vitest's case names and outcomes, while withholding assertion values and exception causes.
function containFailure<Args extends unknown[]>(check: (...args: Args) => Promise<void>) {
  return async (...args: Args) => {
    try {
      await check(...args);
    } catch {
      throw new Error("F1 qualification check failed. Details withheld.");
    }
  };
}

function expectOriginalHistoricalRows(observations: readonly Readonly<{
  id: string; status: string; reference: string; documentary_ref: string; acceptance_criterion?: string;
}>[]) {
  const rows = observations.map(({ id, status, reference }) => ({ id, status, reference }));
  expect(rows).toEqual([
    { id: "DEV-02", status: "PRONTO", reference: "01_Filoni!A3:L3" },
    { id: "ACT-002", status: "BLOCKED", reference: "02_Next_Actions!A3:I3" },
    { id: "ACT-013", status: "READY", reference: "02_Next_Actions!A14:I14" },
    { id: "ACT-021", status: "DONE", reference: "02_Next_Actions!A22:I22" },
  ]);
  const design = observations.find(task => task.id === "ACT-021")?.acceptance_criterion;
  expect(design).toMatch(/Functional design documented.*build unstarted/u);
  for (const row of observations) expect(row.documentary_ref).toContain(row.reference);
}

const processPhase = process.env.F1_RETENTION_PHASE;
const profile = historicalProfile(process.env.F1_RETENTION_PROFILE);

describe.skipIf(profile === "original")("F1 offline DEV-02", () => {
  it("answers from the admitted historical snapshot after OIR, OAG and retention verification", containFailure(async () => {
    const context = await fixture();
    const reply = await context.run();
    expect(reply).toMatchObject({
      ...inert, outcome: "HISTORICAL_OBSERVATION", status_basis: "REGISTRY_REPORTED",
      source_observation_time: "UNKNOWN", provider_atomic_revision: "UNKNOWN", cross_source_atomicity: "UNKNOWN",
      registry_acquired_at: originalHistoricalIdentity.acquired_at,
    });
    if (reply.outcome !== "HISTORICAL_OBSERVATION") throw new Error("Historical observation required");
    const { stream, tasks } = reply;
    expectOriginalHistoricalRows([stream, ...tasks]);
    expect(context.dependencies.readSource).toHaveBeenCalledOnce();
    expect(context.dependencies.retention.save).toHaveBeenCalledOnce();
    expect(context.dependencies.retention.find).toHaveBeenCalledWith(reply.retention_ref);
  }));

  it("denies a registered principal even when a request claims the Founder UI flag", containFailure(async () => {
    const context = await fixture({ principal_id: member });
    const spoofed = { ...request, is_founder: true, status: "REGISTERED" };
    expect(await context.run(spoofed)).toEqual(denial);
    expect(context.dependencies.findAdmission).not.toHaveBeenCalled();
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));

  it("denies a Founder participant without a current OAG permission", containFailure(async () => {
    const context = await fixture();
    context.dependencies.authority.loadCurrentState = async () => null;
    expect(await context.run()).toEqual(denial);
    expect(context.dependencies.findAdmission).not.toHaveBeenCalled();
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));

  it.each([
    { expires_at: at }, { expires_at: "invalid" }, { lifecycle_state: "REVOKED" } as const,
    { session_id: identifier("SessionId", "synthetic:f1:substituted-session") },
  ])("denies an invalid or expired server session: %o", containFailure(async overrides => {
    const context = await fixture(overrides);
    expect(await context.run()).toEqual(denial);
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));

  it("denies an unknown session", containFailure(async () => {
    const context = await fixture();
    expect(await context.run(request, identifier("SessionId", "synthetic:f1:unknown"))).toEqual(denial);
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));

  it.each([
    { tenant_id: identifier("TenantId", "synthetic:f1:other-tenant") },
    { company_id: identifier("CompanyId", "synthetic:f1:other-company") },
    { scope: "DEV-OTHER" },
  ])("denies incompatible tenant, company or scope: %o", containFailure(async override => {
    const context = await fixture();
    expect(await context.run({ ...request, ...override })).toEqual(denial);
    expect(context.dependencies.findAdmission).not.toHaveBeenCalled();
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));

  it("rejects tampered ZIP bytes against the independently supplied digest", containFailure(async () => {
    const context = await fixture();
    const bytes = await context.readZip();
    bytes[0] ^= 1;
    context.dependencies.readSource.mockResolvedValue(bytes);
    expect(await context.run()).toMatchObject({ ...inert, outcome: "ABSTAINED", reason: "SNAPSHOT_DIGEST_MISMATCH" });
    expect(context.dependencies.retention.save).not.toHaveBeenCalled();
  }));

  it("rejects a substituted capture digest even when the ZIP matches", containFailure(async () => {
    const context = await fixture();
    context.dependencies.findAdmission.mockResolvedValue({ ...context.admission, capture_sha256: "0".repeat(64) });
    expect(await context.run()).toMatchObject({ ...inert, outcome: "ABSTAINED", reason: "SNAPSHOT_DIGEST_MISMATCH" });
    expect(context.dependencies.retention.save).not.toHaveBeenCalled();
  }));

  it("abstains if the admitted source is missing", containFailure(async () => {
    const context = await fixture();
    context.dependencies.readSource.mockResolvedValue(null);
    expect(await context.run()).toMatchObject({ ...inert, outcome: "ABSTAINED", reason: "SOURCE_UNAVAILABLE" });
    expect(context.dependencies.retention.save).not.toHaveBeenCalled();
  }));

  it("abstains before retrieval if the source has no trusted admission or has the wrong tenant", containFailure(async () => {
    const context = await fixture();
    context.dependencies.findAdmission.mockResolvedValueOnce(null).mockResolvedValueOnce({
      ...context.admission, tenant_id: identifier("TenantId", "synthetic:f1:other-admission-tenant"),
    });
    for (let index = 0; index < 2; index++) {
      expect(await context.run()).toMatchObject({ ...inert, outcome: "ABSTAINED", reason: "SOURCE_UNAVAILABLE" });
    }
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));

  it("rejects a changed original row reference even with matching checksums and admitted ZIP digest", containFailure(async () => {
    const context = await fixture();
    const files = unzipSync(await context.readZip());
    const manifest = JSON.parse(decode(files["manifest.json"]!));
    manifest.row_maps.find((map: { source_sheet: string }) => map.source_sheet === "02_Next_Actions")
      .csv_row_to_original_sheet_row[1] += 1;
    replaceArtifact(files, "manifest.json", encode(JSON.stringify(manifest)));
    const changed = zipSync(files);
    context.dependencies.findAdmission.mockResolvedValue({ ...context.admission, zip_sha256: digest(changed) });
    context.dependencies.readSource.mockResolvedValue(changed);
    expect(await context.run()).toMatchObject({ ...inert, outcome: "ABSTAINED", reason: "DOCUMENTARY_INTEGRITY_UNVERIFIED" });
    expect(context.dependencies.retention.save).not.toHaveBeenCalled();
  }));

  it("rejects a checksummed CSV whose cells differ from the authenticated capture", containFailure(async () => {
    const context = await fixture();
    const files = unzipSync(await context.readZip());
    const name = "02_Next_Actions.csv";
    const changedCsv = encode(decode(files[name]!).replace("BLOCKED", "SUBSTITUTED"));
    replaceArtifact(files, name, changedCsv);
    const manifest = JSON.parse(decode(files["manifest.json"]!));
    manifest.artifacts[name] = { sha256: digest(changedCsv), size_bytes: changedCsv.length };
    replaceArtifact(files, "manifest.json", encode(JSON.stringify(manifest)));
    const changed = zipSync(files);
    context.dependencies.findAdmission.mockResolvedValue({ ...context.admission, zip_sha256: digest(changed) });
    context.dependencies.readSource.mockResolvedValue(changed);
    expect(await context.run()).toMatchObject({ ...inert, outcome: "ABSTAINED", reason: "DOCUMENTARY_INTEGRITY_UNVERIFIED" });
    expect(context.dependencies.retention.save).not.toHaveBeenCalled();
  }));

  it("rejects inconsistent retained lineage before disclosure", containFailure(async () => {
    const context = await fixture();
    context.dependencies.retention.find.mockImplementation(async () => {
      const stored = context.dependencies.retention.save.mock.calls[0]![0];
      return { ...stored, entries: stored.entries.slice(1) };
    });
    const reply = await context.run();
    expect(reply).toEqual({
      ...inert, interpretation_only: true, requester_content_non_authoritative: true,
      outcome: "ABSTAINED", reason: "DOCUMENTARY_INTEGRITY_UNVERIFIED",
    });
  }));

  it("abstains on a current-state question without a source read or a next-step candidate", containFailure(async () => {
    const context = await fixture();
    expect(await context.run({ ...request, question: "CURRENT_STATUS" })).toEqual({
      ...inert, interpretation_only: true, requester_content_non_authoritative: true,
      outcome: "ABSTAINED", reason: "HISTORICAL_ONLY",
    });
    expect(context.dependencies.findAdmission).not.toHaveBeenCalled();
    expect(context.dependencies.readSource).not.toHaveBeenCalled();
  }));
});

function processInputs() {
  const path = requiredEnv("F1_RETENTION_SOURCE");
  const source: HistoricalSource = historicalProfile(requiredEnv("F1_RETENTION_PROFILE")) === "original"
    ? originalHistoricalSource(path)
    : {
      profile: "synthetic", path,
      zip_sha256: requiredEnv("F1_RETENTION_ZIP_SHA256"),
      capture_sha256: requiredEnv("F1_RETENTION_CAPTURE_SHA256"),
    };
  return { files: createHistoricalProcessFiles(requiredEnv("F1_RETENTION_DIRECTORY")), source };
}

if (processPhase === "A") {
  it("retention subprocess A persists admitted evidence and proof", containFailure(async () => {
    const { files, source } = processInputs();
    const proofWriter: EffectiveAuthorityProofStoreV1["persist"] = async proof => {
      expect(proof.authority_basis).toBe("DIRECT");
      await files.writeProof(proof);
      return "CREATED";
    };
    const acquired = await fixture({}, { source, authority: { persist: proofWriter } });
    // Resolve the very same proof that was issued and persisted by this test fixture.
    acquired.dependencies.authority.find = async () => [await files.readProof()];
    let saved: CanonicalDocumentaryEvidenceRetentionV1 | undefined;
    acquired.dependencies.retention.save.mockImplementation(async value => {
      await files.writeRetention(value);
      saved = value;
      return value.retention_id;
    });
    acquired.dependencies.retention.find.mockImplementation(async () => files.readRetention());

    const outcome = await acquired.run();
    expect(outcome.outcome).toBe("HISTORICAL_OBSERVATION");
    if (outcome.outcome !== "HISTORICAL_OBSERVATION" || !saved) throw new Error("HISTORICAL_RESULT_REQUIRED");
    expect(outcome.retention_ref).toBe(saved.retention_id);
    expect(acquired.dependencies.readSource).toHaveBeenCalledOnce();
    const snapshot = readSnapshotV1(await acquired.readZip(), acquired.admission, request.scope);
    const context = await historicalEvaluationContext(request, acquired.admission, snapshot, at);
    expect(saved.evaluation_cutoff).toBe(context.evaluation_scope.evidence_as_of);
    await files.writeAnchor({ retention_id: outcome.retention_ref, retention_digest: saved.retention_digest, context });
    await files.writeProcess("A", await historicalProcessIdentity());
  }));
}

if (processPhase === "B") {
  async function retrieval(options: {
    authority?: "absent" | "revoked" | "expired";
    request?: Partial<OfflineRequestV1>;
  } = {}) {
    const { files, source } = processInputs();
    const proof = await files.readProof();
    expect(proof.authority_basis).toBe("DIRECT");
    const clock = options.authority === "expired" ? proof.expires_at : retrievalAt;
    const noProofWrites = vi.fn(async (): Promise<never> => { throw new Error("PROOF_ISSUANCE_PROHIBITED"); });
    const authorized = await fixture({ expires_at: "2026-11-29T16:00:00.000Z" }, {
      source, clock, authority: {
        proofs: options.authority === "absent" ? [] : [proof],
        revoked: options.authority === "revoked",
        persist: noProofWrites,
      },
    });
    const query = { ...request, ...options.request };
    const findProof = vi.spyOn(authorized.dependencies.authority, "find");
    const input: Parameters<typeof retrieveHistoricalProcessResult>[0] = {
      request: query, admission: authorized.admission, evaluatedAt: at,
      async authorize() {
        // The existing evaluator's HISTORICAL_ONLY branch is reached only after OIR/OAG
        // verification and exits before admission, source and retention callbacks.
        const result = await authorized.run({ ...query, question: "CURRENT_STATUS" });
        return result.outcome === "ABSTAINED" && result.reason === "HISTORICAL_ONLY" ? "HISTORICAL_ONLY" : "DENIED";
      },
      readAnchor: vi.fn(() => files.readAnchor(requiredEnv("F1_RETENTION_ANCHOR_SHA256"))),
      readRetention: vi.fn(files.readRetention),
      readSource: vi.fn(authorized.readZip),
    };
    return {
      input, findProof, proof, run: () => retrieveHistoricalProcessResult(input),
      expectReadOnly() {
        expect(noProofWrites).not.toHaveBeenCalled();
        expect(authorized.dependencies.findAdmission).not.toHaveBeenCalled();
        expect(authorized.dependencies.readSource).not.toHaveBeenCalled();
        expect(authorized.dependencies.retention.save).not.toHaveBeenCalled();
        expect(authorized.dependencies.retention.find).not.toHaveBeenCalled();
      },
    };
  }

  it("retention subprocess B independently retrieves the historical result", containFailure(async () => {
    const context = await retrieval();
    const result = await context.run();
    expect(result).toMatchObject({
      ...inert, outcome: "HISTORICAL_OBSERVATION", status_basis: "REGISTRY_REPORTED",
      source_observation_time: "UNKNOWN", evaluated_at: at,
    });
    if (result.outcome !== "HISTORICAL_OBSERVATION") throw new Error("HISTORICAL_RESULT_REQUIRED");
    const { files } = processInputs();
    const anchor = await files.readAnchor(requiredEnv("F1_RETENTION_ANCHOR_SHA256"));
    expect(result.retention_id).toBe(anchor.retention_id);
    expect(result.evaluation_cutoff).toBe(anchor.context.evaluation_scope.evidence_as_of);
    expect(result.evaluated_at).toBe(anchor.context.evaluation_scope.evaluated_at);
    expect(Date.parse(retrievalAt)).toBeGreaterThan(Date.parse(at));
    expect(Date.parse(retrievalAt)).toBeLessThan(Date.parse(context.proof.expires_at));
    expect(context.findProof).toHaveBeenCalledWith(expect.objectContaining({ as_of: retrievalAt }));
    if (profile === "original") {
      expect(result.registry_acquired_at).toBe(originalHistoricalIdentity.acquired_at);
      expectOriginalHistoricalRows(result.rows);
    } else {
      expect(result).toMatchObject({
        ...inert, outcome: "HISTORICAL_OBSERVATION", status_basis: "REGISTRY_REPORTED", source_observation_time: "UNKNOWN",
        registry_acquired_at: "2026-11-27T14:20:00.000Z", registry_modified_at: "2026-11-27T14:10:00.000Z",
        evaluation_cutoff: "2026-11-27T14:25:00.000Z", evaluated_at: at,
        rows: [
          { id: "DEV-02", status: "SYNTHETIC_REPORTED", reference: "01_Filoni!A3:L3", documentary_ref: expect.stringMatching(/\/01_Filoni!A3:L3$/u) },
          { id: "SYNTHETIC-TASK", status: "SYNTHETIC_PENDING", acceptance_criterion: "Synthetic criterion",
            reference: "02_Next_Actions!A3:I3", documentary_ref: expect.stringMatching(/\/02_Next_Actions!A3:I3$/u) },
        ],
      });
    }
    expect(context.findProof).toHaveBeenCalledOnce();
    expect(context.input.readRetention).toHaveBeenCalledOnce();
    expect(context.input.readSource).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain("CURRENT_FACT");
    context.expectReadOnly();
    await processInputs().files.writeProcess("B", await historicalProcessIdentity());
  }));

  if (profile === "synthetic") {
    it.each(["absent", "revoked", "expired"] as const)(
      "retention subprocess B denies %s proof before document I/O", containFailure(async authority => {
        const context = await retrieval({ authority });
        await expect(context.run()).resolves.toEqual({ outcome: "DENIED" });
        expect(context.findProof).toHaveBeenCalledOnce();
        for (const read of [context.input.readAnchor, context.input.readRetention, context.input.readSource]) {
          expect(read).not.toHaveBeenCalled();
        }
        context.expectReadOnly();
      }),
    );

    it.each([
      { tenant_id: identifier("TenantId", "synthetic:f1:other-tenant") },
      { company_id: identifier("CompanyId", "synthetic:f1:other-company") },
      { request_id: identifier("CorrelationId", "synthetic:f1:other-request") },
      { scope: "OTHER-SCOPE" },
    ] satisfies Partial<OfflineRequestV1>[])(
      "retention subprocess B denies incompatible context %j", containFailure(async request => {
        const context = await retrieval({ request });
        await expect(context.run()).resolves.toEqual({ outcome: "DENIED" });
        expect(context.input.readRetention).not.toHaveBeenCalled();
        expect(context.input.readSource).not.toHaveBeenCalled();
        context.expectReadOnly();
      }),
    );

    it("retention subprocess B abstains on the present without documentary access", containFailure(async () => {
      const context = await retrieval({ request: { question: "CURRENT_STATUS" } });
      await expect(context.run()).resolves.toEqual({
        outcome: "ABSTAINED", reason: "HISTORICAL_ONLY", current_next_step_candidate_id: null,
      });
      for (const read of [context.input.readAnchor, context.input.readRetention, context.input.readSource]) {
        expect(read).not.toHaveBeenCalled();
      }
      context.expectReadOnly();
    }));

    it("retention subprocess B refuses modified retention and substituted digests", containFailure(async () => {
      const { input } = await retrieval();
      await expect(retrieveHistoricalProcessResult({
        ...input, async readRetention() {
          const retained = await input.readRetention();
          return { ...retained, entries: retained.entries.slice(1) };
        },
      })).rejects.toThrow("DOCUMENTARY_RETENTION_INTEGRITY_INVALID");
      await expect(retrieveHistoricalProcessResult({
        ...input, async readRetention() { return { ...await input.readRetention(), retention_digest: "0".repeat(64) }; },
      })).rejects.toThrow("HISTORICAL_RETENTION_DIGEST_CHANGED");
      await expect(retrieveHistoricalProcessResult({
        ...input, async readSource() {
          const bytes = Uint8Array.from(await input.readSource());
          bytes[0] = bytes[0]! ^ 1;
          return bytes;
        },
      })).rejects.toThrow("SNAPSHOT_DIGEST_MISMATCH");
    }));

    it("retention subprocess B refuses a replacement anchor or a self-consistent replacement artifact", containFailure(async () => {
      const { input } = await retrieval();
      const { files } = processInputs();
      await expect(retrieveHistoricalProcessResult({ ...input, readAnchor: () => files.readAnchor("0".repeat(64)) }))
        .rejects.toThrow("HISTORICAL_ANCHOR_CHANGED");
      await expect(retrieveHistoricalProcessResult({
        ...input, async readRetention() {
          const anchor = await input.readAnchor();
          const retained = await input.readRetention();
          const replacement = await createCanonicalDocumentaryEvidenceRetentionV1({
            ...anchor.context, selected_entries: retained.entries.slice(1),
          });
          expect(replacement.retention_id).not.toBe(anchor.retention_id);
          return replacement;
        },
      })).rejects.toThrow("HISTORICAL_RETENTION_DIGEST_CHANGED");
      await expect(retrieveHistoricalProcessResult({
        ...input, async readAnchor() {
          return { ...await input.readAnchor(), retention_id: `canonical-documentary-evidence-retention:sha256:${"0".repeat(64)}` };
        },
      })).rejects.toThrow("DOCUMENTARY_RETENTION_INTEGRITY_INVALID");
    }));
  }
}

if (!processPhase) {
  it(`${profile} cross-process retention qualification`, { timeout: 45_000 }, containFailure(async () => {
    const directory = await mkdtemp(join(tmpdir(), "f1-retention-private-"));
    try {
      const info = await stat(directory);
      expect(info.mode & 0o777).toBe(0o700);
      expect(info.uid).toBe(process.getuid?.());
      const parent = await historicalProcessIdentity();
      const source = profile === "original"
        ? await preflightOriginalHistoricalSource(process.env.F1_OFFLINE_ZIP)
        : await createSyntheticHistoricalZip(directory);
      const files = createHistoricalProcessFiles(directory);
      const testsA = runHistoricalProcess("A", directory, source);
      expect(testsA).toBe(1);
      const a = await files.readProcess("A");
      expect(() => process.kill(a.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      const anchorDigest = historicalDigest(await readFile(join(directory, "anchor.json")));
      const testsB = runHistoricalProcess("B", directory, source, anchorDigest);
      expect(testsB).toBe(profile === "original" ? 1 : 11);
      const b = await files.readProcess("B");
      expect(() => process.kill(b.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      expect(new Set([parent.pid, a.pid, b.pid]).size).toBe(3);
      for (const child of [a, b]) {
        expect(child.seccomp).toBe(2);
        expect(child.filters).toBeGreaterThanOrEqual(parent.filters);
      }
      process.stdout.write(`F1 ${profile} process evidence: parent=${parent.pid} A=${a.pid} exit=0 tests=${testsA} ESRCH-before-B B=${b.pid} exit=0 tests=${testsB} ESRCH; A evaluated_at=${at} B authority as_of=${retrievalAt}; IPv4/IPv6 EPERM in all processes; seccomp filters=${parent.filters}/${a.filters}/${b.filters}\n`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }));
}

if (!processPhase && profile === "synthetic") {
  describe("historical profile readiness", () => {
    it("selects the synthetic default, recognizes original explicitly and rejects an unknown profile", () => {
      expect(historicalProfile()).toBe("synthetic");
      expect(historicalProfile("synthetic")).toBe("synthetic");
      expect(historicalProfile("original")).toBe("original");
      expect(() => historicalProfile("")).toThrow("HISTORICAL_PROFILE_UNSUPPORTED");
      expect(() => historicalProfile("auto")).toThrow("HISTORICAL_PROFILE_UNSUPPORTED");
    });

    it("rejects absent and relative original inputs without fallback", async () => {
      for (const path of [undefined, "", "source.zip"]) {
        await expect(preflightOriginalHistoricalSource(path)).rejects.toThrow("HISTORICAL_ORIGINAL_INPUT_REQUIRED");
      }
    });

    it("pins the original identities and refuses a private synthetic ZIP in original mode", async () => {
      const directory = await mkdtemp(join(tmpdir(), "f1-retention-readiness-"));
      try {
        const synthetic = await createSyntheticHistoricalZip(directory);
        const selected = originalHistoricalSource(synthetic.path);
        expect(selected).toMatchObject({ profile: "original", path: synthetic.path });
        expect(selected.zip_sha256).not.toBe(synthetic.zip_sha256);
        expect(selected.capture_sha256).not.toBe(synthetic.capture_sha256);
        await expect(preflightOriginalHistoricalSource(join(directory, "missing.zip")))
          .rejects.toThrow("HISTORICAL_ORIGINAL_INPUT_UNAVAILABLE_OR_NOT_PRIVATE");
        await expect(preflightOriginalHistoricalSource(synthetic.path)).rejects.toThrow("SNAPSHOT_DIGEST_MISMATCH");
        const alias = join(directory, "alias.zip");
        await symlink(synthetic.path, alias);
        await expect(preflightOriginalHistoricalSource(alias))
          .rejects.toThrow("HISTORICAL_ORIGINAL_INPUT_UNAVAILABLE_OR_NOT_PRIVATE");
        await chmod(synthetic.path, 0o640);
        await expect(preflightOriginalHistoricalSource(synthetic.path))
          .rejects.toThrow("HISTORICAL_ORIGINAL_INPUT_UNAVAILABLE_OR_NOT_PRIVATE");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  });
}
