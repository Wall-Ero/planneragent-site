import { createOperationalObservationRefV1, createOperationalSubjectRefV1 } from "../cognition/canonical.operational.roles.v1";
import { OPERATIONAL_EDGE_REPRESENTATION } from "../connectors/generic.operational-edge.adapter";
import { consumeExecutedEdgeAcquisitionV2, type AdapterExecutionResult } from "../industrial/adapter.runtime";
import { createGovernedSubjectBindingV1 } from "./governed.multi-source.reality.alignment.v1";
import { assertPersistentRepresentationScopeV2, readFinalizedPersistentReadV2, type PersistentRepresentationScopeV2 } from "./governed.operational.representation.v1";
import type { OperationalSignalScopeBindingV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import { verifyOperationalSignalEvaluationScopeV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import type { GovernedOperationsFactV1 } from "../industrial/preservation/governed.operational.fact.preservation.v1";
import type { OperationalRealityEvidenceRoleV1 } from "./canonical.operational.reality.composition.v1";
import type { GovernedRepresentationObservationInputV1, GovernedSubjectBindingV1 } from "./governed.multi-source.reality.alignment.v1";
import type { GovernedOperationalRepresentationV1 } from "./governed.operational.representation.v1";

export type GovernedPersistentFactSemanticBindingV1=Readonly<{version:1;fact_ref:string;representation_id:string;dimension_ref:string;operational_state_ref:string;process_stage_ref?:string;location_refs:readonly string[];qualification_refs:readonly string[];provenance_refs:readonly string[];causal_lineage_refs:readonly string[];binding_id:string;binding_digest:string;digest_algorithm:"SHA-256";observational_only:true;grants_authority:false;grants_execution:false}>;

const forbidden=["authority","authority_tier","approval","execution","recommendation","confidence","source_rank","plan_role","representation_role"];
function required(v:string|undefined,c:string){const x=v?.trim();if(!x)throw new Error(c);return x}
function refs(v:readonly string[],c:string,empty=false){if(!Array.isArray(v))throw new Error(c);const x=[...new Set(v.map(y=>required(y,c)))].sort();if(!empty&&!x.length)throw new Error(c);return x}
function instant(v:string,c:string){const n=Date.parse(v);if(!Number.isFinite(n)||new Date(n).toISOString()!==v)throw new Error(c);return v}
function canonical(v:unknown):string{if(Array.isArray(v))return`[${v.map(canonical).join(",")}]`;if(v&&typeof v==="object")return`{${Object.entries(v as Record<string,unknown>).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>`${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;return JSON.stringify(v)}
async function sha(v:unknown){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical(v)));return Array.from(new Uint8Array(d),b=>b.toString(16).padStart(2,"0")).join("")}
function freeze<T>(v:T):Readonly<T>{if(v&&typeof v==="object"&&!Object.isFrozen(v)){Object.values(v as Record<string,unknown>).forEach(freeze);Object.freeze(v)}return v}
function safe(v:object){for(const k of forbidden)if(k in v)throw new Error("PERSISTENT_OBSERVATION_UNSAFE_SEMANTIC")}

export async function createGovernedPersistentFactSemanticBindingV1(input:Readonly<{version:1;fact_ref:string;representation_id:string;dimension_ref:string;operational_state_ref:string;process_stage_ref?:string;location_refs:readonly string[];qualification_refs:readonly string[];provenance_refs:readonly string[];causal_lineage_refs:readonly string[]}>):Promise<GovernedPersistentFactSemanticBindingV1>{
 safe(input as object);if(input.version!==1)throw new Error("PERSISTENT_OBSERVATION_BINDING_VERSION_UNSUPPORTED");const value={version:1 as const,fact_ref:required(input.fact_ref,"PERSISTENT_OBSERVATION_FACT_REF_REQUIRED"),representation_id:required(input.representation_id,"PERSISTENT_OBSERVATION_REPRESENTATION_REQUIRED"),dimension_ref:required(input.dimension_ref,"PERSISTENT_OBSERVATION_DIMENSION_REQUIRED"),operational_state_ref:required(input.operational_state_ref,"PERSISTENT_OBSERVATION_STATE_REQUIRED"),...(input.process_stage_ref?{process_stage_ref:required(input.process_stage_ref,"PERSISTENT_OBSERVATION_STAGE_INVALID")}:{ }),location_refs:refs(input.location_refs,"PERSISTENT_OBSERVATION_LOCATION_INVALID",true),qualification_refs:refs(input.qualification_refs,"PERSISTENT_OBSERVATION_QUALIFICATION_REQUIRED"),provenance_refs:refs(input.provenance_refs,"PERSISTENT_OBSERVATION_PROVENANCE_REQUIRED"),causal_lineage_refs:refs(input.causal_lineage_refs,"PERSISTENT_OBSERVATION_LINEAGE_REQUIRED")};const binding_digest=await sha(value);return freeze({...value,binding_id:`governed-persistent-fact-semantic-binding:sha256:${binding_digest}`,binding_digest,digest_algorithm:"SHA-256"as const,observational_only:true as const,grants_authority:false as const,grants_execution:false as const})
}

async function verifyRepresentation(r:GovernedOperationalRepresentationV1){
 const identity={version:r.version,representation_ref:r.representation_ref,company_id:r.company_id,domain_ref:r.domain_ref,governed_scope_refs:r.governed_scope_refs,subject_refs:r.subject_refs,observability:r.observability,refreshability:r.refreshability,refresh_policy_ref:r.refresh_policy_ref},digest=await sha(identity);if(r.version!==1||r.observability!=="PERSISTENT"||r.refreshability!=="INDEPENDENTLY_REFRESHABLE"||r.representation_digest!==digest||r.representation_id!==`governed-operational-representation:sha256:${digest}`)throw new Error("PERSISTENT_OBSERVATION_REPRESENTATION_INVALID");const semantic={...identity,representation_id:r.representation_id,representation_digest:r.representation_digest,source_binding_refs:r.source_binding_refs,provenance_refs:r.provenance_refs,causal_lineage_refs:r.causal_lineage_refs};if(r.artifact_digest!==await sha(semantic)||r.digest_algorithm!=="SHA-256"||r.observational_only!==true||r.grants_authority!==false||r.grants_execution!==false)throw new Error("PERSISTENT_OBSERVATION_REPRESENTATION_INVALID")
}
async function verifyBinding(b:GovernedPersistentFactSemanticBindingV1){const value={version:b.version,fact_ref:b.fact_ref,representation_id:b.representation_id,dimension_ref:b.dimension_ref,operational_state_ref:b.operational_state_ref,...(b.process_stage_ref?{process_stage_ref:b.process_stage_ref}:{}),location_refs:b.location_refs,qualification_refs:b.qualification_refs,provenance_refs:b.provenance_refs,causal_lineage_refs:b.causal_lineage_refs},digest=await sha(value);if(b.binding_digest!==digest||b.binding_id!==`governed-persistent-fact-semantic-binding:sha256:${digest}`||b.digest_algorithm!=="SHA-256"||b.observational_only!==true||b.grants_authority!==false||b.grants_execution!==false)throw new Error("PERSISTENT_OBSERVATION_BINDING_INVALID")}
function role(f:GovernedOperationsFactV1):OperationalRealityEvidenceRoleV1{return f.semantic.family==="ORDERS"?"CURRENT_PLAN":f.semantic.family==="PRODUCTION_ORDERS"?"PLANNED_PRODUCTION":f.semantic.family==="INVENTORY"?"CURRENT_FACT":f.semantic.family==="MOVEMENTS"||f.semantic.family==="MATERIAL_MOVEMENTS"?"REALIZED_EVENT":(()=>{throw new Error("PERSISTENT_OBSERVATION_FACT_FAMILY_UNSUPPORTED")})()}
function temporal(f:GovernedOperationsFactV1){const s=f.semantic;if(s.family==="ORDERS")return{observed_at:instant(s.observed_at,"PERSISTENT_OBSERVATION_TIME_INVALID"),effective_from:instant(s.effective_at,"PERSISTENT_OBSERVATION_TIME_INVALID")};if(s.family==="INVENTORY")return{observed_at:instant(s.observed_at,"PERSISTENT_OBSERVATION_TIME_INVALID"),effective_from:instant(s.observed_at,"PERSISTENT_OBSERVATION_TIME_INVALID")};if(s.family==="MOVEMENTS"||s.family==="MATERIAL_MOVEMENTS")return{observed_at:instant(s.occurred_at,"PERSISTENT_OBSERVATION_TIME_INVALID"),effective_from:instant(s.occurred_at,"PERSISTENT_OBSERVATION_TIME_INVALID")};if(s.family==="PRODUCTION_ORDERS")return{observed_at:instant(f.provenance.acquired_at,"PERSISTENT_OBSERVATION_TIME_INVALID"),effective_from:instant(s.scheduled_at,"PERSISTENT_OBSERVATION_TIME_INVALID")};throw new Error("PERSISTENT_OBSERVATION_FACT_FAMILY_UNSUPPORTED")}
function claim(f:GovernedOperationsFactV1){const s=f.semantic;if(s.family==="MASTER_BOM")throw new Error("PERSISTENT_OBSERVATION_FACT_FAMILY_UNSUPPORTED");return{kind:"QUANTITY"as const,value:s.quantity.value,unit_ref:`unit:${s.quantity.canonical_unit??s.quantity.source_unit}`}}
function primaryRole(f:GovernedOperationsFactV1){const value=f.role_bindings.observation??f.role_bindings.plan_element;if(!value)throw new Error("PERSISTENT_OBSERVATION_ROLE_BINDING_REQUIRED");return value}

export async function bridgeGovernedPersistentSourceFactV1(input:Readonly<{version:1;fact:GovernedOperationsFactV1;representation:GovernedOperationalRepresentationV1;evaluation_scope:OperationalSignalScopeBindingV1;subject_binding:GovernedSubjectBindingV1;semantic_binding:GovernedPersistentFactSemanticBindingV1}>):Promise<GovernedRepresentationObservationInputV1>{
 safe(input as object);if(input.version!==1)throw new Error("PERSISTENT_OBSERVATION_BRIDGE_VERSION_UNSUPPORTED");await Promise.all([verifyRepresentation(input.representation),verifyBinding(input.semantic_binding),verifyOperationalSignalEvaluationScopeV1(input.evaluation_scope.scope,input.evaluation_scope.scope)]);const{fact,representation:r,evaluation_scope:e,subject_binding:s,semantic_binding:b}=input,scope=e.scope;if(r.company_id!==scope.company_id||r.domain_ref!==fact.domain_ref||!r.governed_scope_refs.includes(scope.scope_id)||!r.subject_refs.includes(fact.role_bindings.subject.subject_id)||fact.role_bindings.subject.company_id!==scope.company_id)throw new Error("PERSISTENT_OBSERVATION_SCOPE_MISMATCH");if(b.fact_ref!==fact.fact_id||b.representation_id!==r.representation_id)throw new Error("PERSISTENT_OBSERVATION_BINDING_MISMATCH");if(!r.source_binding_refs.some(x=>x===fact.provenance.connector_identity_id||x===fact.provenance.source_representation||x===fact.provenance.source_system))throw new Error("PERSISTENT_OBSERVATION_SOURCE_BINDING_MISMATCH");if(!s.members.some(x=>x.representation_identity_ref===r.representation_id&&x.local_subject_ref===fact.source_fact_ref)||s.canonical_subject?.subject_id!==fact.role_bindings.subject.subject_id)throw new Error("PERSISTENT_OBSERVATION_SUBJECT_BINDING_MISMATCH");const pr=primaryRole(fact);return freeze({version:1,observation_ref:fact.fact_id,source:{kind:"PERSISTENT_REPRESENTATION",representation:r,original_source_identity_ref:fact.provenance.source_system},local_subject_ref:fact.source_fact_ref,subject_binding:s,...temporal(fact),dimension_ref:b.dimension_ref,operational_state_ref:b.operational_state_ref,...(b.process_stage_ref?{process_stage_ref:b.process_stage_ref}:{}),evidence_role:role(fact),claim:claim(fact),location_refs:b.location_refs,qualification_refs:refs([...b.qualification_refs,...("qualification_ref"in pr?[pr.qualification_ref]:pr.evidence_refs)],"PERSISTENT_OBSERVATION_QUALIFICATION_REQUIRED"),provenance_refs:refs([...b.provenance_refs,...pr.provenance_refs,...r.provenance_refs],"PERSISTENT_OBSERVATION_PROVENANCE_REQUIRED"),causal_lineage_refs:refs([...b.causal_lineage_refs,...pr.causal_lineage_refs,...r.causal_lineage_refs,fact.fact_id,fact.fact_digest,scope.source_snapshot_ref],"PERSISTENT_OBSERVATION_LINEAGE_REQUIRED")})
}

const admittedStateObservations = new WeakMap<GovernedRepresentationObservationInputV1, PersistentRepresentationScopeV2>();

export function readAdmittedPersistentStateScopeV2(
  observation: GovernedRepresentationObservationInputV1,
  tenant_id: string,
  evaluation_scope: OperationalSignalScopeBindingV1,
): PersistentRepresentationScopeV2 {
  const binding = admittedStateObservations.get(observation);
  if (!binding || observation.source.kind !== "PERSISTENT_REPRESENTATION" || observation.source.representation.version !== 2) {
    throw new Error("PERSISTENT_STATE_OBSERVATION_UNADMITTED");
  }
  assertPersistentRepresentationScopeV2(observation.source.representation, tenant_id, evaluation_scope, binding);
  return binding;
}

type EdgeAcquisitionEnvelope = Readonly<{
  sourceRepresentation: string;
  sourceRepresentationVersion: string;
  acquisition: Readonly<{
    tenantId: string; companyId: string; sourceSystem: string; connectorIdentityId: string; connectorRevision: number;
    capabilityId: string; acquisitionReference: string; authorizationReference: string; acquiredAt: string;
  }>;
  observations: readonly Readonly<{
    observation_id: string; source_asset_id: string; observed_at: string;
    payload: Readonly<{ governed_scope_ref: string; source_snapshot_ref: string; state_ref: string; effective_from: string; effective_until: string; source_row_ref: string }>;
  }>[];
}>;

export async function bridgeGovernedPersistentStateAcquisitionV2(
  execution: Extract<AdapterExecutionResult, { ok: true }>,
  binding: PersistentRepresentationScopeV2,
  evaluation_scope: OperationalSignalScopeBindingV1,
): Promise<readonly GovernedRepresentationObservationInputV1[]> {
  const r = binding.representation, scope = evaluation_scope.scope;
  await verifyOperationalSignalEvaluationScopeV1(scope, { request_id: binding.request_id, company_id: r.company_id });
  assertPersistentRepresentationScopeV2(r, execution.tenant_id, evaluation_scope, binding);
  const admission = readFinalizedPersistentReadV2(binding);
  const acquisition = admission && consumeExecutedEdgeAcquisitionV2(execution, admission);
  if (!admission || !acquisition) throw new Error("PERSISTENT_STATE_ACQUISITION_MISMATCH");
  const { receipt } = acquisition;
  const envelope = acquisition.output as EdgeAcquisitionEnvelope | undefined;
  const a = envelope?.acquisition;
  if (!envelope || envelope.sourceRepresentation !== OPERATIONAL_EDGE_REPRESENTATION ||
      envelope.sourceRepresentationVersion !== "1" || !a ||
      receipt.byte_digest !== admission.snapshot.expected_sha256 || receipt.revision_ref !== admission.snapshot.revision_ref ||
      receipt.source_snapshot_ref !== scope.source_snapshot_ref || receipt.acquired_at !== a.acquiredAt ||
      receipt.derivation?.normalization_ref !== admission.normalization_ref ||
      (receipt.derivation && !/^[a-f0-9]{64}$/u.test(receipt.derivation.normalized_digest)) ||
      execution.capability_id !== binding.capability_id || execution.acquisition_reference !== binding.acquisition_context_ref ||
      execution.connector_identity_id !== r.source_binding_ref || execution.source_system !== r.source_identity_ref ||
      a.tenantId !== r.tenant_id || a.companyId !== r.company_id || a.sourceSystem !== r.source_identity_ref ||
      a.capabilityId !== execution.capability_id || a.connectorIdentityId !== execution.connector_identity_id ||
      a.connectorRevision !== execution.connector_revision || a.acquisitionReference !== execution.acquisition_reference ||
      !execution.authorization_reference || a.authorizationReference !== execution.authorization_reference ||
      !Array.isArray(envelope.observations) || !envelope.observations.length) {
    throw new Error("PERSISTENT_STATE_ACQUISITION_MISMATCH");
  }
  const acquired_at = instant(a.acquiredAt, "PERSISTENT_STATE_TIME_INVALID");
  const evidence_as_of = instant(evaluation_scope.evidence_as_of, "PERSISTENT_STATE_TIME_INVALID");
  const evaluated_at = instant(evaluation_scope.evaluated_at, "PERSISTENT_STATE_TIME_INVALID");
  if (acquired_at < execution.executed_at || acquired_at > evaluated_at || evidence_as_of > evaluated_at) {
    throw new Error("PERSISTENT_STATE_TIME_INVALID");
  }

  const observations: GovernedRepresentationObservationInputV1[] = [];
  const seen = new Set<string>();
  const sourceRows = new Set<string>();
  const prefix = `${r.governed_scope_ref}/`;
  const provenance_refs = refs([a.acquisitionReference, a.authorizationReference, scope.source_snapshot_ref,
    binding.admission_ref, admission.authority_proof_ref, receipt.revision_ref, `sha256:${receipt.byte_digest}`, ...r.provenance_refs], "PERSISTENT_STATE_PROVENANCE_REQUIRED");
  for (const row of envelope.observations) {
    const observed_at = instant(row.observed_at, "PERSISTENT_STATE_TIME_INVALID");
    const effective_from = instant(row.payload?.effective_from, "PERSISTENT_STATE_TIME_INVALID");
    const effective_until = instant(row.payload?.effective_until, "PERSISTENT_STATE_TIME_INVALID");
    if (effective_from > evidence_as_of || effective_until <= evaluated_at ||
        effective_until <= effective_from) throw new Error("PERSISTENT_STATE_NOT_CURRENT");
    const sourceRow = row.payload?.source_row_ref;
    if (!sourceRow?.trim() || sourceRows.has(sourceRow) || observed_at > evidence_as_of || observed_at > acquired_at || !row.observation_id || seen.has(row.observation_id) ||
        typeof row.source_asset_id !== "string" || !row.source_asset_id.startsWith(prefix) ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(row.source_asset_id.slice(prefix.length)) ||
        !row.payload || Object.keys(row.payload).length !== 6 || row.payload.governed_scope_ref !== r.governed_scope_ref ||
        row.payload.source_snapshot_ref !== scope.source_snapshot_ref || !binding.allowed_state_refs.includes(row.payload.state_ref)) {
      throw new Error("PERSISTENT_STATE_OBSERVATION_INVALID");
    }
    seen.add(row.observation_id);
    sourceRows.add(sourceRow);
    const rowProvenance = refs([...provenance_refs, sourceRow], "PERSISTENT_STATE_PROVENANCE_REQUIRED");
    const subject = await createOperationalSubjectRefV1({
      version: 1, tenant_id: r.tenant_id, company_id: r.company_id, profile: binding.profile,
      subject_kind: binding.subject_kind, subject_ref: row.source_asset_id,
    });
    const fact_digest = await sha({ row, receipt, provenance_refs: rowProvenance, binding_ref: binding.binding_ref,
      representation_id: r.representation_id, connector_revision: execution.connector_revision });
    const observation_ref = `governed-state-observation:v2:sha256:${fact_digest}`;
    const lineage = refs([binding.binding_ref, observation_ref, `sha256:${fact_digest}`, ...r.causal_lineage_refs], "PERSISTENT_STATE_LINEAGE_REQUIRED");
    const role = await createOperationalObservationRefV1({
      version: 1, subject, scope_ref: scope.scope_id, evidence_refs: [observation_ref], provenance_refs: rowProvenance,
      causal_lineage_refs: lineage, observation_ref, observed_at, effective_at: effective_from, qualification_ref: binding.admission_ref,
    });
    const subject_binding = await createGovernedSubjectBindingV1({
      version: 1, outcome: "SAME_SUBJECT", members: [
        { representation_identity_ref: r.representation_id, local_subject_ref: row.source_asset_id },
      ], canonical_subject: subject, binding_evidence_refs: [role.role_id], provenance_refs: rowProvenance, causal_lineage_refs: lineage,
    });
    const observation: GovernedRepresentationObservationInputV1 = freeze({
      version: 1, observation_ref, source: { kind: "PERSISTENT_REPRESENTATION", representation: r,
        original_source_identity_ref: r.source_identity_ref },
      local_subject_ref: row.source_asset_id, subject_binding, observed_at, effective_from, effective_until,
      dimension_ref: binding.dimension_ref, operational_state_ref: binding.operational_state_ref, evidence_role: "CURRENT_FACT",
      claim: { kind: "STATE", value_ref: row.payload.state_ref }, location_refs: [], qualification_refs: [role.qualification_ref],
      provenance_refs: rowProvenance, causal_lineage_refs: refs([...lineage, role.role_id], "PERSISTENT_STATE_LINEAGE_REQUIRED"),
    });
    observations.push(observation);
  }
  await acquisition.revalidate();
  for (const observation of observations) admittedStateObservations.set(observation, binding);
  return Object.freeze(observations);
}
