import {
  bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1,
} from "../cockpit/operational.signal.evaluation.scope.v1";
import { createOperationalDomainEvidenceProfileV1 } from "../cognition/canonical.operational.roles.v1";
import type { SyntheticDocumentaryAdmissionV1 } from "../governance/organizational-authority/documentary.authority.binding.v1";
import {
  createCanonicalDocumentaryEvidenceRetentionV1, retrieveCanonicalDocumentaryEvidenceV1,
} from "../reality/canonical.documentary.evidence.retention.v1";
import { readStagingWorkRegistryObservationV1 } from "../reality/work.registry.source.admission.v1";
import type { Env } from "../types/env";
import type { conversationRequestBoundaryV1 } from "./protected.documentary.conversation.route.v1";

type Dependencies = NonNullable<Parameters<typeof conversationRequestBoundaryV1>[2]>;
type StagingBindings = Readonly<{
  ACT022_DOCUMENTARY_PROFILE?: string;
  ACT022_DOCUMENTARY_ADMISSION_V1?: string;
  ACT022_DOCUMENTARY_BYTES_V1?: string;
}>;
type Manifest = Readonly<{
  version: 1; classification: "SYNTHETIC_STAGING_ONLY";
  admission: SyntheticDocumentaryAdmissionV1;
  revision_ref: string; profile_digest: string; task_sheet_id: number;
  valid_from: string; valid_until: string; historical_only: boolean;
}>;

export function isDocumentaryStagingV1(env: Env & StagingBindings): boolean {
  return env.ENVIRONMENT === "staging" && env.ACT022_DOCUMENTARY_PROFILE === "DEV02_SYNTHETIC_V1";
}

const tenant_id = "tenant:fixture", company_id = "company:fixture";
const requested_scope = {
  domain: "fixture.documentary", intents: ["INFORM"], scopes: ["DEV-02"], limits: [],
  team_or_subordinate_actor_ids: [], operational_constraints: [],
} as const;
const createProfile = () => createOperationalDomainEvidenceProfileV1({
  version: 1, profile_ref: "profile:fixture:dev02", domain_ref: `domain:${requested_scope.domain}`, profile_version: "1",
  supported_subject_kinds: ["PROJECT_ACTIVITY"], relationship_family_ref: "relationships:project",
  evidence_mappings: [{ evidence_kind: "ACTIVITY_STATUS", role: "OBSERVATION", modality: "SNAPSHOT" }],
});
const instant = (x: string) => typeof x === "string" && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;

export function documentaryStagingDependenciesV1(env: Env & StagingBindings): Dependencies | undefined {
  if (!isDocumentaryStagingV1(env) || !env.POLICIES_DB) return undefined;
  const now = () => new Date(Date.now()).toISOString();
  // This closure belongs to one Worker request. It never shares admissions across requests.
  let admitted: {
    manifest: Manifest;
    entry: Awaited<ReturnType<typeof retrieveCanonicalDocumentaryEvidenceV1>>["entry"];
    bound_retention_id: string;
  } | undefined;

  return {
    db: env.POLICIES_DB, now, tenant_id, company_id, requested_scope,
    sources: {
      mode: "SYNTHETIC_OFFLINE_ONLY",
      async find(query) {
        const raw = env.ACT022_DOCUMENTARY_ADMISSION_V1;
        if (!raw || typeof raw !== "string" || raw.length > 65536) return [];
        const manifest = JSON.parse(raw) as Manifest;
        if (manifest.version !== 1 || manifest.classification !== "SYNTHETIC_STAGING_ONLY" ||
            typeof manifest.revision_ref !== "string" || !/^revision:synthetic:[A-Za-z0-9._-]+$/u.test(manifest.revision_ref) ||
            manifest.profile_digest !== (await createProfile()).profile_digest || typeof manifest.historical_only !== "boolean" ||
            !Number.isSafeInteger(manifest.task_sheet_id) || manifest.task_sheet_id <= 0 ||
            !instant(manifest.valid_from) || !instant(manifest.valid_until)) return [];
        const at = now();
        if (manifest.valid_from > at || at >= manifest.valid_until) return [];
        const original = manifest.admission;
        const { entry } = await retrieveCanonicalDocumentaryEvidenceV1(original.retention, original.documentary_ref, {
          tenant_id, composition: null, retention_id: original.retention_id, evaluation_scope: original.evaluation_scope,
        });
        if (entry.source_document_digest !== original.expected_sha256 ||
            original.evaluation_scope.scope.company_id !== company_id ||
            original.evaluation_scope.scope.domain !== requested_scope.domain ||
            original.evaluation_scope.scope.evidence_selection_ref !== original.admission_ref ||
            original.evaluation_scope.evaluated_at > at) return [];
        const previous = admitted?.manifest;
        if (previous && (previous.admission.retention_id !== original.retention_id || previous.revision_ref !== manifest.revision_ref ||
            previous.profile_digest !== manifest.profile_digest || previous.task_sheet_id !== manifest.task_sheet_id ||
            previous.valid_from !== manifest.valid_from || previous.valid_until !== manifest.valid_until ||
            previous.historical_only !== manifest.historical_only)) return [];
        const evaluation_scope = await bindOperationalSignalsToScopeV1({
          scope: await createOperationalSignalEvaluationScopeV1({
            version: 1, scope_type: "REQUEST_DATASET", request_id: query.correlation_id, company_id,
            domain: requested_scope.domain, evidence_selection_ref: original.admission_ref,
            source_snapshot_ref: original.evaluation_scope.scope.source_snapshot_ref,
          }),
          request_id: query.correlation_id, company_id,
          evidence_as_of: original.evaluation_scope.evidence_as_of, evaluated_at: original.evaluation_scope.evaluated_at,
        });
        // Preserve the original attestation and its timestamps. The derived retention binds the same
        // entry to this request and never replaces or mutates the retained original.
        const retention = await createCanonicalDocumentaryEvidenceRetentionV1({
          tenant_id, evaluation_scope, composition: null, selected_entries: [entry],
        });
        admitted = { manifest, entry, bound_retention_id: retention.retention_id };
        return [{ ...original, evaluation_scope, retention, retention_id: retention.retention_id }];
      },
    },
    async readHistoricalBytes(binding) {
      if (!admitted || admitted.bound_retention_id !== binding.retention_id) return null;
      const bytes = env.ACT022_DOCUMENTARY_BYTES_V1;
      return typeof bytes === "string" && bytes.length <= 4096 ? new TextEncoder().encode(bytes) : null;
    },
    observeStagingBytes(binding, bytes, evaluated_at) {
      if (!admitted || admitted.bound_retention_id !== binding.retention_id) throw new Error("STAGING_BINDING_MISMATCH");
      const { manifest, entry } = admitted;
      const evidence_as_of = manifest.admission.evaluation_scope.evidence_as_of;
      const observation = readStagingWorkRegistryObservationV1(bytes, {
        source_identity_ref: binding.source_identity_ref, source_snapshot_ref: binding.source_snapshot_ref,
        documentary_ref: binding.documentary_ref, expected_sha256: binding.expected_sha256,
        revision_ref: manifest.revision_ref, profile_digest: manifest.profile_digest, task_sheet_id: manifest.task_sheet_id,
        tenant_id, company_id, acquired_at: entry.documentary_acquired_at, evidence_as_of, evaluated_at,
        observed_at: !manifest.historical_only && entry.source_observation_time.kind === "INSTANT" ? entry.source_observation_time.at : undefined,
      });
      return {
        ...observation, evidence_as_of, original_retention_id: manifest.admission.retention_id,
        revision_ref: manifest.revision_ref, historical: manifest.historical_only || entry.source_observation_time.kind === "UNKNOWN",
      };
    },
  };
}
