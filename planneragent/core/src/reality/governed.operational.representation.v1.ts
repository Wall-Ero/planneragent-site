import type { OperationalEdgeSnapshotV2 } from "../connectors/generic.operational-edge.adapter";
import { createOperationalDomainEvidenceProfileV1, resolveOperationalEvidenceRoleV1, type OperationalDomainEvidenceProfileV1, type OperationalSubjectRefV1 } from "../cognition/canonical.operational.roles.v1";
import type { OperationalSignalScopeBindingV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import { bindOperationalSignalsToScopeV1, verifyOperationalSignalEvaluationScopeV1 } from "../cockpit/operational.signal.evaluation.scope.v1";

export type OperationalRepresentationRelationshipKindV1="DERIVED_FROM"|"DEPENDS_ON"|"SHARED_ORIGIN"|"INDEPENDENT";
export type AdHocOperationalEvidenceKindV1="XLSX"|"CSV"|"EMAIL"|"CHAT"|"DOCUMENT"|"USER_STATEMENT"|"OTHER";
export type GovernedOperationalRepresentationV1=Readonly<{version:1;representation_ref:string;representation_id:string;representation_digest:string;artifact_digest:string;digest_algorithm:"SHA-256";company_id:string;domain_ref:string;governed_scope_refs:readonly string[];subject_refs:readonly string[];source_binding_refs:readonly string[];provenance_refs:readonly string[];causal_lineage_refs:readonly string[];observability:"PERSISTENT";refreshability:"INDEPENDENTLY_REFRESHABLE";refresh_policy_ref:string;observational_only:true;grants_authority:false;grants_execution:false}>;
export type OperationalRepresentationRelationshipV1=Readonly<{version:1;relationship_kind:OperationalRepresentationRelationshipKindV1;source_representation_id:string;target_representation_id:string;independence:"ESTABLISHED"|"NOT_ESTABLISHED";independence_evidence_refs:readonly string[];provenance_refs:readonly string[];causal_lineage_refs:readonly string[];relationship_id:string;relationship_digest:string;digest_algorithm:"SHA-256";observational_only:true;grants_authority:false;grants_execution:false}>;
export type GovernedOperationalEvidenceIntroductionV1=Readonly<{version:1;evidence_ref:string;introduction_mode:"REQUEST_BOUND_AD_HOC";evidence_kind:AdHocOperationalEvidenceKindV1;provenance_refs:readonly string[];causal_lineage_refs:readonly string[];creates_operational_representation:false}>|Readonly<{version:1;evidence_ref:string;introduction_mode:"PERSISTENT_REPRESENTATION_OBSERVATION";representation_id:string;provenance_refs:readonly string[];causal_lineage_refs:readonly string[];creates_operational_representation:false}>;
export type ObservationBreadthV1=Readonly<{version:1;breadth_kind:"DISTINCT_GOVERNED_OPERATIONAL_REPRESENTATIONS";company_id:string;scope_id:string;scope_digest:string;evidence_as_of:string;evaluated_at:string;representations:readonly string[];count:number;breadth_id:string;breadth_digest:string;digest_algorithm:"SHA-256";observational_only:true;tier_independent:true;confidence_independent:true;grants_authority:false;grants_execution:false}>;

const forbidden=["authority_tier","intelligence_mode","inference_provider","commercial_plan","confidence","quality_score","price"];
const relationshipKinds=new Set<OperationalRepresentationRelationshipKindV1>(["DERIVED_FROM","DEPENDS_ON","SHARED_ORIGIN","INDEPENDENT"]),evidenceKinds=new Set<AdHocOperationalEvidenceKindV1>(["XLSX","CSV","EMAIL","CHAT","DOCUMENT","USER_STATEMENT","OTHER"]);
function required(v:string|undefined,code:string){const x=v?.trim();if(!x)throw new Error(code);return x}
function refs(v:readonly string[],code:string,empty=false){if(!Array.isArray(v))throw new Error(code);const x=[...new Set(v.map(y=>required(y,code)))].sort();if(!empty&&!x.length)throw new Error(code);return x}
function canonical(v:unknown):string{if(Array.isArray(v))return`[${v.map(canonical).join(",")}]`;if(v&&typeof v==="object")return`{${Object.entries(v as Record<string,unknown>).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>`${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;return JSON.stringify(v)}
async function sha(v:unknown){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical(v)));return Array.from(new Uint8Array(d),b=>b.toString(16).padStart(2,"0")).join("")}
function freeze<T>(v:T):Readonly<T>{if(v&&typeof v==="object"&&!Object.isFrozen(v)){Object.values(v as Record<string,unknown>).forEach(freeze);Object.freeze(v)}return v}
function safe(input:object){for(const key of forbidden)if(key in input)throw new Error("IORS_UNSUPPORTED_SEMANTIC")}

export async function createGovernedOperationalRepresentationV1(input:Readonly<{version:1;representation_ref:string;company_id:string;domain_ref:string;governed_scope_refs:readonly string[];subjects:readonly OperationalSubjectRefV1[];source_binding_refs:readonly string[];provenance_refs:readonly string[];causal_lineage_refs:readonly string[];observability:"PERSISTENT";refreshability:"INDEPENDENTLY_REFRESHABLE";refresh_policy_ref:string}>):Promise<GovernedOperationalRepresentationV1>{
 safe(input as object);if(input.version!==1)throw new Error("IORS_VERSION_UNSUPPORTED");if(input.observability!=="PERSISTENT"||input.refreshability!=="INDEPENDENTLY_REFRESHABLE")throw new Error("IORS_PERSISTENT_REFRESHABILITY_REQUIRED");
 const company_id=required(input.company_id,"IORS_COMPANY_REQUIRED"),domain_ref=required(input.domain_ref,"IORS_DOMAIN_REQUIRED");for(const subject of input.subjects)if(subject.company_id!==company_id||subject.domain_ref!==domain_ref)throw new Error("IORS_SUBJECT_SCOPE_MISMATCH");
 const identity={version:1 as const,representation_ref:required(input.representation_ref,"IORS_REPRESENTATION_REF_REQUIRED"),company_id,domain_ref,governed_scope_refs:refs(input.governed_scope_refs,"IORS_SCOPE_REQUIRED"),subject_refs:refs(input.subjects.map(x=>x.subject_id),"IORS_SUBJECT_REQUIRED",true),observability:input.observability,refreshability:input.refreshability,refresh_policy_ref:required(input.refresh_policy_ref,"IORS_REFRESH_POLICY_REQUIRED")};const representation_digest=await sha(identity),representation_id=`governed-operational-representation:sha256:${representation_digest}`;
 const semantic={...identity,representation_id,representation_digest,source_binding_refs:refs(input.source_binding_refs,"IORS_SOURCE_BINDING_REQUIRED"),provenance_refs:refs(input.provenance_refs,"IORS_PROVENANCE_REQUIRED"),causal_lineage_refs:refs(input.causal_lineage_refs,"IORS_LINEAGE_REQUIRED")};const artifact_digest=await sha(semantic);return freeze({...semantic,artifact_digest,digest_algorithm:"SHA-256"as const,observational_only:true as const,grants_authority:false as const,grants_execution:false as const});
}
export async function createOperationalRepresentationRelationshipV1(input:Readonly<{version:1;relationship_kind:OperationalRepresentationRelationshipKindV1;source:GovernedOperationalRepresentation;target:GovernedOperationalRepresentation;independence_evidence_refs?:readonly string[];provenance_refs:readonly string[];causal_lineage_refs:readonly string[]}>):Promise<OperationalRepresentationRelationshipV1>{
 safe(input as object);if(input.version!==1||!relationshipKinds.has(input.relationship_kind)||input.source.company_id!==input.target.company_id||input.source.representation_id===input.target.representation_id)throw new Error("IORS_RELATIONSHIP_INVALID");const independence=input.relationship_kind==="INDEPENDENT"?"ESTABLISHED"as const:"NOT_ESTABLISHED"as const,evidence=refs(input.independence_evidence_refs??[],"IORS_INDEPENDENCE_EVIDENCE_REQUIRED",input.relationship_kind!=="INDEPENDENT");if(input.relationship_kind==="INDEPENDENT"&&!evidence.length)throw new Error("IORS_INDEPENDENCE_EVIDENCE_REQUIRED");
 const semantic={version:1 as const,relationship_kind:input.relationship_kind,source_representation_id:input.source.representation_id,target_representation_id:input.target.representation_id,independence,independence_evidence_refs:evidence,provenance_refs:refs(input.provenance_refs,"IORS_RELATIONSHIP_PROVENANCE_REQUIRED"),causal_lineage_refs:refs([...input.causal_lineage_refs,input.source.representation_id,input.target.representation_id],"IORS_RELATIONSHIP_LINEAGE_REQUIRED")};const relationship_digest=await sha(semantic);return freeze({...semantic,relationship_id:`operational-representation-relationship:sha256:${relationship_digest}`,relationship_digest,digest_algorithm:"SHA-256"as const,observational_only:true as const,grants_authority:false as const,grants_execution:false as const});
}
export function classifyGovernedOperationalEvidenceV1(input:Readonly<{version:1;evidence_ref:string;evidence_kind:AdHocOperationalEvidenceKindV1;provenance_refs:readonly string[];causal_lineage_refs:readonly string[]}>|Readonly<{version:1;evidence_ref:string;representation:GovernedOperationalRepresentation;provenance_refs:readonly string[];causal_lineage_refs:readonly string[]}>):GovernedOperationalEvidenceIntroductionV1{
 if(input.version!==1)throw new Error("IORS_EVIDENCE_VERSION_UNSUPPORTED");if("evidence_kind"in input&&!evidenceKinds.has(input.evidence_kind))throw new Error("IORS_EVIDENCE_KIND_UNSUPPORTED");const base={version:1 as const,evidence_ref:required(input.evidence_ref,"IORS_EVIDENCE_REF_REQUIRED"),provenance_refs:refs(input.provenance_refs,"IORS_EVIDENCE_PROVENANCE_REQUIRED"),causal_lineage_refs:refs(input.causal_lineage_refs,"IORS_EVIDENCE_LINEAGE_REQUIRED"),creates_operational_representation:false as const};return freeze("representation"in input?{...base,introduction_mode:"PERSISTENT_REPRESENTATION_OBSERVATION"as const,representation_id:input.representation.representation_id}:{...base,introduction_mode:"REQUEST_BOUND_AD_HOC"as const,evidence_kind:input.evidence_kind});
}
export async function createObservationBreadthV1(input:Readonly<{version:1;evaluation_scope:OperationalSignalScopeBindingV1;representations:readonly GovernedOperationalRepresentation[];tenant_id?:string;persistent_scopes?:readonly PersistentRepresentationScopeV2[]}>):Promise<ObservationBreadthV1>{
 safe(input as object);if(input.version!==1)throw new Error("OBSERVATION_BREADTH_VERSION_UNSUPPORTED");const scope=input.evaluation_scope.scope;await verifyOperationalSignalEvaluationScopeV1(scope,scope);const eligible=input.representations.filter(x=>{
  if(x.version===1&&!isPersistentRepresentationIdV2(x.representation_id))return x.company_id===scope.company_id&&x.governed_scope_refs.includes(scope.scope_id);
  if(x.version!==2)throw new Error("IORS_PERSISTENT_SCOPE_REQUIRED");
  assertPersistentRepresentationScopeV2(x,input.tenant_id,input.evaluation_scope,input.persistent_scopes?.find(binding=>binding.representation===x));
  return true;
 });if(eligible.length!==input.representations.length)throw new Error("OBSERVATION_BREADTH_SCOPE_MISMATCH");const representations=refs(eligible.map(x=>x.representation_id),"OBSERVATION_BREADTH_REPRESENTATION_INVALID",true),semantic={version:1 as const,breadth_kind:"DISTINCT_GOVERNED_OPERATIONAL_REPRESENTATIONS"as const,company_id:scope.company_id,scope_id:scope.scope_id,scope_digest:scope.scope_digest,evidence_as_of:input.evaluation_scope.evidence_as_of,evaluated_at:input.evaluation_scope.evaluated_at,representations,count:representations.length};const breadth_digest=await sha(semantic);return freeze({...semantic,breadth_id:`observation-breadth:sha256:${breadth_digest}`,breadth_digest,digest_algorithm:"SHA-256"as const,observational_only:true as const,tier_independent:true as const,confidence_independent:true as const,grants_authority:false as const,grants_execution:false as const});
}

const persistentIdentityPrefix = "governed-operational-representation:v2:sha256:";
export const isPersistentRepresentationIdV2 = (id: string) => id.startsWith(persistentIdentityPrefix);

type PersistentIdentityV2 = Readonly<{
  version: 2;
  representation_ref: string;
  tenant_id: string;
  company_id: string;
  domain_ref: string;
  governed_scope_ref: string;
  source_binding_ref: string;
  source_identity_ref: string;
  profile_digest: string;
  refresh_policy_ref: string;
}>;

export type GovernedOperationalRepresentationV2 = PersistentIdentityV2 &
  Omit<GovernedOperationalRepresentationV1, "version" | "governed_scope_refs" | "subject_refs" | "source_binding_refs">;
export type GovernedOperationalRepresentation = GovernedOperationalRepresentationV1 | GovernedOperationalRepresentationV2;

export async function createGovernedOperationalRepresentationV2(input: PersistentIdentityV2 &
  Pick<GovernedOperationalRepresentationV1, "provenance_refs" | "causal_lineage_refs">): Promise<GovernedOperationalRepresentationV2> {
  safe(input);
  if (input.version !== 2 || !/^[a-f0-9]{64}$/u.test(input.profile_digest)) throw new Error("IORS_PERSISTENT_IDENTITY_INVALID");
  const identity = {
    version: 2 as const,
    representation_ref: required(input.representation_ref, "IORS_REPRESENTATION_REF_REQUIRED"),
    tenant_id: required(input.tenant_id, "IORS_TENANT_REQUIRED"),
    company_id: required(input.company_id, "IORS_COMPANY_REQUIRED"),
    domain_ref: required(input.domain_ref, "IORS_DOMAIN_REQUIRED"),
    governed_scope_ref: required(input.governed_scope_ref, "IORS_SCOPE_REQUIRED"),
    source_binding_ref: required(input.source_binding_ref, "IORS_SOURCE_BINDING_REQUIRED"),
    source_identity_ref: required(input.source_identity_ref, "IORS_SOURCE_IDENTITY_REQUIRED"),
    profile_digest: input.profile_digest,
    refresh_policy_ref: required(input.refresh_policy_ref, "IORS_REFRESH_POLICY_REQUIRED"),
    observability: "PERSISTENT" as const,
    refreshability: "INDEPENDENTLY_REFRESHABLE" as const,
  };
  const representation_digest = await sha(identity);
  const semantic = {
    ...identity, representation_digest, representation_id: persistentIdentityPrefix + representation_digest,
    provenance_refs: refs(input.provenance_refs, "IORS_PROVENANCE_REQUIRED"),
    causal_lineage_refs: refs(input.causal_lineage_refs, "IORS_LINEAGE_REQUIRED"),
  };
  return freeze({
    ...semantic, artifact_digest: await sha(semantic), digest_algorithm: "SHA-256" as const,
    observational_only: true as const, grants_authority: false as const, grants_execution: false as const,
  });
}

type PersistentScopeLookupV2 = Readonly<{
  representation_id: string;
  tenant_id: string;
  company_id: string;
  domain_ref: string;
  request_id: string;
  scope_id: string;
  scope_digest: string;
  source_snapshot_ref: string;
  evidence_as_of: string;
  evaluated_at: string;
  acquisition_context_ref: string;
  workload_id: string;
}>;

export type PersistentRepresentationGrantV2 = Readonly<{
  representation: GovernedOperationalRepresentationV2;
  profile: OperationalDomainEvidenceProfileV1;
  request_id: string;
  scope_id: string;
  scope_digest: string;
  source_snapshot_ref: string;
  evidence_as_of: string;
  evaluated_at: string;
  acquisition_context_ref: string;
  workload_id: string;
  subject_kind: string;
  evidence_kind: string;
  dimension_ref: string;
  operational_state_ref: string;
  allowed_state_refs: readonly string[];
  admission_ref: string;
  capability_id: "read_edge_observations";
}>;

// Configured server-side alongside connector access; caller request data supplies no grant.
export type PersistentScopeResolverV2 = (query: PersistentScopeLookupV2) => Promise<PersistentRepresentationGrantV2 | null>;
export type PersistentRepresentationScopeV2 = PersistentRepresentationGrantV2 & Readonly<{
  version: 2;
  binding_ref: string;
}>;
export type PersistentReadQueryV2 = Omit<PersistentScopeLookupV2, "evaluated_at">;
export type PersistentReadAdmissionV2 = Readonly<{
  grant: Omit<PersistentRepresentationGrantV2, "evaluated_at">;
  snapshot: OperationalEdgeSnapshotV2;
  authority_proof_ref: string;
  historical_only: boolean;
  normalization_ref?: string;
  revalidate(): Promise<boolean>;
  decode?(bytes: Uint8Array): Promise<unknown>;
}>;
export type PersistentReadResolverV2 = (query: PersistentReadQueryV2) => Promise<PersistentReadAdmissionV2 | null>;

const readAdmissions = new WeakSet<PersistentReadAdmissionV2>();
const finalizedReads = new WeakMap<PersistentRepresentationScopeV2, PersistentReadAdmissionV2>();
const serverEvaluations = new WeakSet<OperationalSignalScopeBindingV1>();

export async function samplePersistentEvaluationV2(
  input: Omit<Parameters<typeof bindOperationalSignalsToScopeV1>[0], "evaluated_at">,
  now: () => number,
) {
  const evaluated_at = new Date(now()).toISOString();
  const evaluation = await bindOperationalSignalsToScopeV1({ ...input, evaluated_at });
  serverEvaluations.add(evaluation);
  return evaluation;
}


export async function resolvePersistentReadAdmissionV2(
  representation: GovernedOperationalRepresentationV2, tenant_id: string,
  evaluation: Pick<OperationalSignalScopeBindingV1, "scope" | "evidence_as_of">,
  execution: Readonly<{ acquisition_context_ref: string; workload_id: string }>,
  resolve?: PersistentReadResolverV2,
): Promise<PersistentReadAdmissionV2> {
  const { scope, evidence_as_of } = evaluation;
  if (scope.scope_type !== "REQUEST_DATASET") throw new Error("IORS_PERSISTENT_SCOPE_TYPE_UNSUPPORTED");
  requireInstant(evidence_as_of);
  await verifyOperationalSignalEvaluationScopeV1(scope, { request_id: scope.request_id, company_id: representation.company_id });
  const query = freeze({
    representation_id: representation.representation_id, tenant_id, company_id: scope.company_id,
    domain_ref: `domain:${scope.domain}`, request_id: scope.request_id, scope_id: scope.scope_id,
    scope_digest: scope.scope_digest, source_snapshot_ref: scope.source_snapshot_ref, evidence_as_of, ...execution,
  });
  const candidate = await resolve?.(query);
  if (!candidate) throw new Error("IORS_PERSISTENT_SCOPE_REQUIRED");
  const grant = structuredClone(candidate.grant);
  const snapshot = structuredClone(candidate.snapshot);
  await verifyPersistentGrant(grant, representation, query);
  if (candidate.historical_only !== false) throw new Error("IORS_PERSISTENT_SCOPE_HISTORICAL");
  if (typeof candidate.revalidate !== "function" ||
      (candidate.decode ? typeof candidate.decode !== "function" || !candidate.normalization_ref?.trim() :
        candidate.normalization_ref !== undefined)) throw new Error("IORS_PERSISTENT_SCOPE_MISMATCH");
  if (grant.admission_ref !== scope.evidence_selection_ref || snapshot.source_snapshot_ref !== scope.source_snapshot_ref ||
      !/^[a-f0-9]{64}$/u.test(snapshot.expected_sha256) || !snapshot.revision_ref?.trim() ||
      !candidate.authority_proof_ref?.trim()) throw new Error("IORS_PERSISTENT_SCOPE_MISMATCH");
  const admission = freeze({
    grant, snapshot, authority_proof_ref: candidate.authority_proof_ref,
    historical_only: candidate.historical_only, normalization_ref: candidate.normalization_ref,
    revalidate: candidate.revalidate, decode: candidate.decode,
  });
  readAdmissions.add(admission);
  return admission;
}

export async function finalizePersistentReadAdmissionV2(
  admission: PersistentReadAdmissionV2, evaluation: OperationalSignalScopeBindingV1,
) {
  assertPersistentReadAdmittedV2(admission);
  if (!serverEvaluations.has(evaluation)) throw new Error("IORS_PERSISTENT_SCOPE_TIME_UNATTESTED");
  const { grant } = admission;
  const binding = await resolvePersistentRepresentationScopeV2(grant.representation, grant.representation.tenant_id,
    evaluation, { acquisition_context_ref: grant.acquisition_context_ref, workload_id: grant.workload_id },
    async () => ({ ...grant, evaluated_at: evaluation.evaluated_at }));
  finalizedReads.set(binding, admission);
  return binding;
}

export function assertPersistentReadAdmittedV2(admission: PersistentReadAdmissionV2) {
  if (!readAdmissions.has(admission)) throw new Error("IORS_PERSISTENT_SCOPE_UNADMITTED");
}

export function readFinalizedPersistentReadV2(binding: PersistentRepresentationScopeV2) {
  return finalizedReads.get(binding);
}

function requireInstant(value: string) {
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error("IORS_PERSISTENT_SCOPE_TIME_INVALID");
  }
}

const issuedPersistentScopes = new WeakSet<PersistentRepresentationScopeV2>();

export async function resolvePersistentRepresentationScopeV2(
  representation: GovernedOperationalRepresentationV2,
  tenant_id: string,
  evaluation: OperationalSignalScopeBindingV1,
  execution: Readonly<{ acquisition_context_ref: string; workload_id: string }>,
  resolve?: PersistentScopeResolverV2,
): Promise<PersistentRepresentationScopeV2> {
  const { scope, evidence_as_of, evaluated_at } = evaluation;
  if (scope.scope_type !== "REQUEST_DATASET") throw new Error("IORS_PERSISTENT_SCOPE_TYPE_UNSUPPORTED");
  const cutoff = Date.parse(evidence_as_of), evaluated = Date.parse(evaluated_at);
  if (!Number.isFinite(cutoff) || !Number.isFinite(evaluated) || cutoff > evaluated ||
      new Date(cutoff).toISOString() !== evidence_as_of || new Date(evaluated).toISOString() !== evaluated_at) {
    throw new Error("IORS_PERSISTENT_SCOPE_TIME_INVALID");
  }
  await verifyOperationalSignalEvaluationScopeV1(scope, { request_id: scope.request_id, company_id: representation.company_id });
  const query = freeze({
    representation_id: representation.representation_id, tenant_id, company_id: scope.company_id,
    domain_ref: `domain:${scope.domain}`, request_id: scope.request_id, scope_id: scope.scope_id,
    scope_digest: scope.scope_digest, source_snapshot_ref: scope.source_snapshot_ref, evidence_as_of, evaluated_at,
    ...execution,
  });
  const admission = await resolve?.(query);
  if (!admission) throw new Error("IORS_PERSISTENT_SCOPE_REQUIRED");
  const trusted = structuredClone(admission);
  if (trusted.evaluated_at !== evaluated_at) throw new Error("IORS_PERSISTENT_SCOPE_MISMATCH");
  const { canonicalRepresentation, profile } = await verifyPersistentGrant(trusted, representation, query);
  const binding = freeze({
    ...trusted, representation: canonicalRepresentation, profile, version: 2 as const,
    admission_ref: required(trusted.admission_ref, "IORS_PERSISTENT_SCOPE_ADMISSION_REQUIRED"),
    dimension_ref: required(trusted.dimension_ref, "IORS_PERSISTENT_SCOPE_DIMENSION_REQUIRED"),
    operational_state_ref: required(trusted.operational_state_ref, "IORS_PERSISTENT_SCOPE_STATE_REQUIRED"),
    allowed_state_refs: refs(trusted.allowed_state_refs, "IORS_PERSISTENT_SCOPE_STATES_REQUIRED"),
    binding_ref: `iors-evaluation-binding:v2:sha256:${await sha({ query, trusted })}`,
  });
  issuedPersistentScopes.add(binding);
  return binding;
}

async function verifyPersistentGrant(
  trusted: PersistentReadAdmissionV2["grant"], representation: GovernedOperationalRepresentationV2, query: PersistentReadQueryV2,
) {
  const canonicalRepresentation = await createGovernedOperationalRepresentationV2(trusted.representation);
  const profile = await createOperationalDomainEvidenceProfileV1(trusted.profile);
  const mapping = resolveOperationalEvidenceRoleV1(profile, trusted.evidence_kind);
  if (canonical(representation) !== canonical(canonicalRepresentation) || canonical(trusted.representation) !== canonical(canonicalRepresentation) ||
      canonicalRepresentation.tenant_id !== query.tenant_id || canonicalRepresentation.company_id !== query.company_id ||
      canonicalRepresentation.domain_ref !== query.domain_ref || trusted.request_id !== query.request_id ||
      trusted.scope_id !== query.scope_id || trusted.scope_digest !== query.scope_digest ||
      trusted.source_snapshot_ref !== query.source_snapshot_ref || trusted.evidence_as_of !== query.evidence_as_of ||
      trusted.acquisition_context_ref !== query.acquisition_context_ref ||
      trusted.workload_id !== query.workload_id || trusted.capability_id !== "read_edge_observations" ||
      profile.domain_ref !== query.domain_ref || profile.profile_digest !== canonicalRepresentation.profile_digest ||
      !profile.supported_subject_kinds.includes(trusted.subject_kind) || mapping.role !== "OBSERVATION" || mapping.modality !== "SNAPSHOT") {
    throw new Error("IORS_PERSISTENT_SCOPE_MISMATCH");
  }
  return { canonicalRepresentation, profile };
}

export function assertPersistentRepresentationScopeV2(
  representation: GovernedOperationalRepresentationV2,
  tenant_id: string | undefined,
  evaluation: OperationalSignalScopeBindingV1,
  binding?: PersistentRepresentationScopeV2,
): asserts binding is PersistentRepresentationScopeV2 {
  const scope = evaluation.scope;
  if (scope.scope_type !== "REQUEST_DATASET") throw new Error("IORS_PERSISTENT_SCOPE_TYPE_UNSUPPORTED");
  if (!binding || !issuedPersistentScopes.has(binding) || binding.representation !== representation ||
      representation.tenant_id !== tenant_id || representation.company_id !== scope.company_id ||
      representation.domain_ref !== `domain:${scope.domain}` || binding.request_id !== scope.request_id ||
      binding.scope_id !== scope.scope_id || binding.scope_digest !== scope.scope_digest ||
      binding.source_snapshot_ref !== scope.source_snapshot_ref || binding.evidence_as_of !== evaluation.evidence_as_of ||
      binding.evaluated_at !== evaluation.evaluated_at) throw new Error("IORS_PERSISTENT_SCOPE_MISMATCH");
}
