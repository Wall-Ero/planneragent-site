import { verifyOperationalSignalEvaluationScopeV1, type OperationalSignalScopeBindingV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import type { GovernedSourceEventCoverageCapabilityV1 } from "../cognition/governed.source.event.coverage.capability.v1";
import { executeAdapter, readExecutedEdgeAcquisitionV2, type AdapterExecutionInput, type AdapterExecutionResult, type AdapterRuntimeOptions } from "../industrial/adapter.runtime";
import type { ConnectorAccessServices } from "../industrial/connector.access";
import type { GovernedOperationsFactV1 } from "../industrial/preservation/governed.operational.fact.preservation.v1";
import { verifyCanonicalOperationalRealityCompositionV1, type CanonicalOperationalRealityCompositionV1 } from "./canonical.operational.reality.composition.v1";
import type { GovernedMultiSourceRealityAlignmentV1, GovernedRepresentationObservationInputV1, GovernedSubjectBindingV1, GovernedTemporalBindingV1 } from "./governed.multi-source.reality.alignment.v1";
import {
  isPersistentRepresentationIdV2, resolvePersistentReadAdmissionV2, finalizePersistentReadAdmissionV2, samplePersistentEvaluationV2,
  type GovernedOperationalRepresentation, type ObservationBreadthV1, type OperationalRepresentationRelationshipV1,
  type PersistentReadResolverV2, type PersistentReadAdmissionV2,
} from "./governed.operational.representation.v1";
import { composeExistingObservedOperationalRealityV1 } from "./multi-source.operational.reality.runtime.v1";
import { bridgeGovernedPersistentSourceFactV1, bridgeGovernedPersistentStateAcquisitionV2, type GovernedPersistentFactSemanticBindingV1 } from "./persistent.source.observation.bridge.v1";

export type GovernedAcquisitionFactBindingV1=Readonly<{fact_ref:string;subject_binding:GovernedSubjectBindingV1;semantic_binding:GovernedPersistentFactSemanticBindingV1}>;
export type GovernedAcquisitionEntryV1=Readonly<{version:1;acquisition_id:string;execution:AdapterExecutionInput;representation:GovernedOperationalRepresentation;fact_bindings:readonly GovernedAcquisitionFactBindingV1[]}>;
export type GovernedAcquisitionEvaluationBatchV1=Readonly<{version:1;tenant_id:string;company_id:string;request_id:string;evaluation_scope:OperationalSignalScopeBindingV1;evidence_as_of:string;evidence_selection_ref:string;source_snapshot_ref:string;acquisitions:readonly GovernedAcquisitionEntryV1[];temporal_bindings:readonly GovernedTemporalBindingV1[];representation_relationships:readonly OperationalRepresentationRelationshipV1[];coverage:readonly GovernedSourceEventCoverageCapabilityV1[]}>;
export type GovernedAcquisitionExecutionEvidenceV1=Readonly<{acquisition_id:string;capability_id:string;connector_id:string;connector_identity_id:string;connector_revision:number;acquisition_reference:string;authorization_reference:string;source_system:string;executed_at:string;acquired_at?:string;evaluated_at?:string;revision_ref?:string;source_snapshot_ref?:string;byte_digest?:string;authority_proof_ref?:string;derivation?:Readonly<{normalization_ref:string;normalized_digest:string}>;governed_fact_refs:readonly string[];observation_refs:readonly string[]}>;
export type GovernedAcquisitionEvaluationResultV1=Readonly<{version:1;batch_id:string;batch_digest:string;digest_algorithm:"SHA-256";tenant_id:string;company_id:string;request_id:string;scope_id:string;scope_digest:string;evidence_as_of:string;evidence_selection_ref:string;source_snapshot_ref:string;adapter_results:readonly AdapterExecutionResult[];adapter_execution_evidence:readonly GovernedAcquisitionExecutionEvidenceV1[];admitted_governed_facts:readonly GovernedOperationsFactV1[];admitted_governed_fact_refs:readonly string[];admitted_observation_refs:readonly string[];observation_breadth:ObservationBreadthV1;alignment:GovernedMultiSourceRealityAlignmentV1;canonical_reality:CanonicalOperationalRealityCompositionV1;provenance_refs:readonly string[];causal_lineage_refs:readonly string[];observational_only:true;recommended:false;executable:false;grants_authority:false;grants_execution:false}>;
export type GovernedAcquisitionBatchDependenciesV1=Readonly<{access_services:ConnectorAccessServices;adapter_options?:AdapterRuntimeOptions;execute_adapter?:typeof executeAdapter;persistent_scope_resolver?:PersistentReadResolverV2}>;

export class GovernedAcquisitionBatchErrorV1 extends Error{constructor(message:string,readonly acquisition_id?:string,readonly adapter_result?:AdapterExecutionResult){super(message);this.name="GovernedAcquisitionBatchErrorV1"}}

function required(value:string|undefined,code:string){const normalized=value?.trim();if(!normalized)throw new Error(code);return normalized}
function canonical(value:unknown):string{if(Array.isArray(value))return`[${value.map(canonical).join(",")}]`;if(value&&typeof value==="object")return`{${Object.entries(value as Record<string,unknown>).filter(([,entry])=>entry!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([key,entry])=>`${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;return JSON.stringify(value)}
async function sha(value:unknown){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical(value)));return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("")}
function freeze<T>(value:T):Readonly<T>{if(value&&typeof value==="object"&&!Object.isFrozen(value)){Object.values(value as Record<string,unknown>).forEach(freeze);Object.freeze(value)}return value}
async function verifyFact(fact:GovernedOperationsFactV1){const{fact_id:_id,fact_digest:_digest,grants_execution:_execution,observational_only:_observational,...semantic}=fact,digest=await sha(semantic),sourceDigest=fact.source_fact_ref.replace(/^governed-source-fact:sha256:/,"");if(!/^[a-f0-9]{64}$/.test(sourceDigest)||fact.fact_id!==`governed-operations-fact:sha256:${sourceDigest}`||fact.fact_digest!==digest||`company:${fact.company_id}`!==fact.role_bindings.subject.company_id||fact.observational_only!==true||fact.grants_execution!==false)throw new Error("GOVERNED_ACQUISITION_FACT_INTEGRITY_INVALID")}
function resultSemantic(value:GovernedAcquisitionEvaluationResultV1){return{version:value.version,tenant_id:value.tenant_id,company_id:value.company_id,request_id:value.request_id,scope_id:value.scope_id,scope_digest:value.scope_digest,evidence_as_of:value.evidence_as_of,evidence_selection_ref:value.evidence_selection_ref,source_snapshot_ref:value.source_snapshot_ref,adapter_execution_evidence:value.adapter_execution_evidence,admitted_governed_fact_refs:value.admitted_governed_fact_refs,admitted_governed_fact_bindings:value.admitted_governed_facts.map(fact=>({fact_ref:fact.fact_id,fact_digest:fact.fact_digest})),admitted_observation_refs:value.admitted_observation_refs,observation_breadth_id:value.observation_breadth.breadth_id,alignment_id:value.alignment.alignment_id,canonical_reality_id:value.canonical_reality.composition_id,provenance_refs:value.provenance_refs,causal_lineage_refs:value.causal_lineage_refs}}
function governedFacts(result:Extract<AdapterExecutionResult,{ok:true}>){const output=result.output;if(!output||typeof output!=="object"||!Array.isArray((output as Record<string,unknown>).governedFacts))throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_FACTS_REQUIRED");return (output as {governedFacts:unknown[]}).governedFacts as GovernedOperationsFactV1[]}
async function verifySubjectBinding(binding:GovernedSubjectBindingV1){const semantic={version:binding.version,outcome:binding.outcome,members:binding.members,...(binding.canonical_subject?{canonical_subject:binding.canonical_subject}:{}),binding_evidence_refs:binding.binding_evidence_refs,provenance_refs:binding.provenance_refs,causal_lineage_refs:binding.causal_lineage_refs},digest=await sha(semantic);if(binding.binding_digest!==digest||binding.binding_id!==`governed-subject-binding:sha256:${digest}`||binding.digest_algorithm!=="SHA-256"||binding.observational_only!==true||binding.grants_authority!==false||binding.grants_execution!==false)throw new Error("GOVERNED_ACQUISITION_SUBJECT_BINDING_INVALID")}
async function verifyTemporalBinding(binding:GovernedTemporalBindingV1){const semantic={version:binding.version,left_observation_ref:binding.left_observation_ref,right_observation_ref:binding.right_observation_ref,...(binding.left_effectivity?{left_effectivity:binding.left_effectivity}:{}),...(binding.right_effectivity?{right_effectivity:binding.right_effectivity}:{}),outcome:binding.outcome,relevance_evidence_refs:binding.relevance_evidence_refs},digest=await sha(semantic);if(binding.binding_digest!==digest||binding.binding_id!==`governed-temporal-binding:sha256:${digest}`||binding.digest_algorithm!=="SHA-256"||binding.observational_only!==true||binding.grants_authority!==false||binding.grants_execution!==false)throw new Error("GOVERNED_ACQUISITION_TEMPORAL_BINDING_INVALID")}
async function verifyRelationship(relationship:OperationalRepresentationRelationshipV1){const semantic={version:relationship.version,relationship_kind:relationship.relationship_kind,source_representation_id:relationship.source_representation_id,target_representation_id:relationship.target_representation_id,independence:relationship.independence,independence_evidence_refs:relationship.independence_evidence_refs,provenance_refs:relationship.provenance_refs,causal_lineage_refs:relationship.causal_lineage_refs},digest=await sha(semantic);if(relationship.relationship_digest!==digest||relationship.relationship_id!==`operational-representation-relationship:sha256:${digest}`||relationship.digest_algorithm!=="SHA-256"||relationship.observational_only!==true||relationship.grants_authority!==false||relationship.grants_execution!==false)throw new Error("GOVERNED_ACQUISITION_REPRESENTATION_RELATIONSHIP_INVALID")}

export async function executeGovernedAcquisitionEvaluationBatchV1(input:GovernedAcquisitionEvaluationBatchV1,dependencies:GovernedAcquisitionBatchDependenciesV1):Promise<GovernedAcquisitionEvaluationResultV1>{
 if(input.version!==1)throw new Error("GOVERNED_ACQUISITION_BATCH_VERSION_UNSUPPORTED");
 const temporal = input.acquisitions.some(entry => entry.representation.version === 2);
 if (temporal && input.acquisitions.some(entry => entry.representation.version !== 2)) {
   throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_MIXED_VERSIONS");
 }
 if (temporal) input=freeze(structuredClone(input));
 const tenant=required(input.tenant_id,"GOVERNED_ACQUISITION_TENANT_REQUIRED"),company=required(input.company_id,"GOVERNED_ACQUISITION_COMPANY_REQUIRED"),request=required(input.request_id,"GOVERNED_ACQUISITION_REQUEST_REQUIRED"),scope=input.evaluation_scope.scope;
 await verifyOperationalSignalEvaluationScopeV1(scope,scope);if(scope.company_id!==company||scope.request_id!==request||scope.scope_id!==input.evaluation_scope.scope.scope_id||scope.evidence_selection_ref!==input.evidence_selection_ref||scope.source_snapshot_ref!==input.source_snapshot_ref||input.evaluation_scope.evidence_as_of!==input.evidence_as_of)throw new Error("GOVERNED_ACQUISITION_BATCH_BOUNDARY_MISMATCH");if(!input.acquisitions.length||new Set(input.acquisitions.map(entry=>required(entry.acquisition_id,"GOVERNED_ACQUISITION_ID_REQUIRED"))).size!==input.acquisitions.length)throw new Error("GOVERNED_ACQUISITION_ENTRIES_INVALID");
 const execute=dependencies.execute_adapter??executeAdapter,adapter_results:AdapterExecutionResult[]=[],adapter_execution_evidence:GovernedAcquisitionExecutionEvidenceV1[]=[],facts:GovernedOperationsFactV1[]=[],observations:GovernedRepresentationObservationInputV1[]=[];
 const acquisitions: { id: string; result: Extract<AdapterExecutionResult, { ok: true }>; admission: PersistentReadAdmissionV2 }[] = [];
 const clock = dependencies.adapter_options?.now ?? Date.now;
 const revalidate = [];
 if (temporal && new Set(input.acquisitions.map(entry => entry.execution.data_access_context.contextId)).size !== input.acquisitions.length) {
   throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_CONTEXT_REPLAY");
 }
 for(const entry of input.acquisitions){
  if(entry.representation.version===2){
   const { execution, representation } = entry;
   const { data_access_context: data, workload_identity: workload } = execution;
   if(entry.version!==1 || entry.fact_bindings.length || workload.tenantId!==tenant ||
      data.tenantId!==tenant || data.targetTenantId!==tenant || data.sourceSystem!==representation.source_identity_ref ||
      representation.company_id!==company || representation.tenant_id!==tenant ||
      representation.domain_ref!==`domain:${scope.domain}` || execution.capability_id!=="read_edge_observations" ||
      data.transportEvidence.connectorIdentityId!==representation.source_binding_ref ||
      data.encryptionEvidence.connectorIdentityId!==representation.source_binding_ref) {
    throw new GovernedAcquisitionBatchErrorV1("IORS_PERSISTENT_SCOPE_MISMATCH",entry.acquisition_id);
   }
   const admission=await resolvePersistentReadAdmissionV2(representation,tenant,input.evaluation_scope,{
    acquisition_context_ref:data.contextId,workload_id:workload.workloadId,
   },dependencies.persistent_scope_resolver);
   const access=dependencies.access_services;
   const result=await executeAdapter(execution,{
    authenticateWorkload:evidence=>access.authenticateWorkload(evidence),
    resolveConnectorCredential:reference=>access.resolveConnectorCredential(reference),
    authorizeConnectorUse:request=>request.connectorIdentity.identityId===representation.source_binding_ref &&
     request.workload.workloadId===admission.grant.workload_id && request.workload.tenantId===tenant
     ? access.authorizeConnectorUse(request) : Promise.resolve(false),
   }, {
     ...dependencies.adapter_options,
     governedEdgeRead: { admission, now: clock },
   });
   adapter_results.push(result);
   if(!result.ok)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_ADAPTER_FAILED",entry.acquisition_id,result);
   acquisitions.push({ id: entry.acquisition_id, result, admission });
   continue;
  }
  if(entry.representation.version!==1||isPersistentRepresentationIdV2(entry.representation.representation_id)||entry.version!==1||entry.execution.workload_identity.tenantId!==tenant||entry.execution.data_access_context.tenantId!==tenant||entry.representation.company_id!==company||!entry.representation.governed_scope_refs.includes(scope.scope_id))throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_ENTRY_BOUNDARY_MISMATCH",entry.acquisition_id);const result=await execute(entry.execution,dependencies.access_services,dependencies.adapter_options);adapter_results.push(result);if(!result.ok)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_ADAPTER_FAILED",entry.acquisition_id,result);if(result.tenant_id!==tenant||result.capability_id!==entry.execution.capability_id||!entry.representation.source_binding_refs.includes(result.connector_identity_id))throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_EXECUTION_MISMATCH",entry.acquisition_id,result);
  const acquired=governedFacts(result),bindings=new Map(entry.fact_bindings.map(binding=>[binding.fact_ref,binding]));if(bindings.size!==entry.fact_bindings.length)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_BINDING_DUPLICATE",entry.acquisition_id);const observationRefs:string[]=[];
  for(const fact of acquired){if(fact.provenance.acquisition_reference!==result.acquisition_reference||fact.provenance.authorization_reference!==result.authorization_reference||fact.provenance.connector_identity_id!==result.connector_identity_id||fact.provenance.capability_id!==result.capability_id||fact.role_bindings.subject.company_id!==company)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_FACT_BOUNDARY_MISMATCH",entry.acquisition_id);facts.push(fact);const binding=bindings.get(fact.fact_id);if(fact.fact_family==="MASTER_BOM"){if(binding)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_STRUCTURAL_FACT_NOT_OBSERVABLE",entry.acquisition_id);continue}if(!binding)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_BINDING_REQUIRED",entry.acquisition_id);await verifySubjectBinding(binding.subject_binding);const observation=await bridgeGovernedPersistentSourceFactV1({version:1,fact,representation:entry.representation,evaluation_scope:input.evaluation_scope,subject_binding:binding.subject_binding,semantic_binding:binding.semantic_binding});observations.push(observation);observationRefs.push(observation.observation_ref);bindings.delete(fact.fact_id)}if(bindings.size)throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_BINDING_FACT_MISSING",entry.acquisition_id);
  adapter_execution_evidence.push(freeze({acquisition_id:entry.acquisition_id,capability_id:result.capability_id,connector_id:result.connector_id,connector_identity_id:result.connector_identity_id,connector_revision:result.connector_revision,acquisition_reference:result.acquisition_reference,authorization_reference:result.authorization_reference,source_system:result.source_system,executed_at:result.executed_at,governed_fact_refs:acquired.map(fact=>fact.fact_id).sort(),observation_refs:observationRefs.sort()}))}
 if (temporal) {
   const evaluation_scope = await samplePersistentEvaluationV2({
     scope, request_id: request, company_id: company, evidence_as_of: input.evidence_as_of,
   }, clock);
   const { evaluated_at } = evaluation_scope;
   input = { ...input, evaluation_scope };
   const evaluationTime = Date.parse(evaluated_at);
   let previousAcquisitionEnd = Number.NEGATIVE_INFINITY;
   // Check the full receipt sequence before any binding or observation can be finalized.
   const verifiedAcquisitions = acquisitions.map(entry => {
     const acquired = readExecutedEdgeAcquisitionV2(entry.result, entry.admission);
     if (!acquired) throw new GovernedAcquisitionBatchErrorV1("PERSISTENT_STATE_ACQUISITION_MISMATCH", entry.id);
     const executionTime = Date.parse(entry.result.executed_at);
     const acquisitionEnd = Date.parse(acquired.receipt.acquired_at);
     if (!(previousAcquisitionEnd <= executionTime && executionTime <= acquisitionEnd && acquisitionEnd <= evaluationTime)) {
       throw new GovernedAcquisitionBatchErrorV1("GOVERNED_ACQUISITION_CLOCK_REGRESSION", entry.id);
     }
     previousAcquisitionEnd = acquisitionEnd;
     return { ...entry, acquired };
   });
   for (const { id, result, admission, acquired } of verifiedAcquisitions) {
     revalidate.push(acquired.revalidate);
     const binding = await finalizePersistentReadAdmissionV2(admission, evaluation_scope);
     const admitted = await bridgeGovernedPersistentStateAcquisitionV2(result, binding, evaluation_scope);
     observations.push(...admitted);
     adapter_execution_evidence.push(freeze({
       acquisition_id: id, capability_id: result.capability_id, connector_id: result.connector_id,
       connector_identity_id: result.connector_identity_id, connector_revision: result.connector_revision,
       acquisition_reference: result.acquisition_reference, authorization_reference: result.authorization_reference,
       source_system: result.source_system, executed_at: result.executed_at, governed_fact_refs: [],
       observation_refs: admitted.map(observation => observation.observation_ref).sort(),
       ...acquired.receipt, evaluated_at, authority_proof_ref: admission.authority_proof_ref,
     }));
   }
   // Recheck even the earliest read after the last bridge has completed.
   for (const check of revalidate) await check();
 }
 if(!observations.length)throw new Error("GOVERNED_ACQUISITION_OBSERVATIONS_REQUIRED");await Promise.all(input.temporal_bindings.map(verifyTemporalBinding));await Promise.all(input.representation_relationships.map(verifyRelationship));const observationSet=new Set(observations.map(observation=>observation.observation_ref));if(input.temporal_bindings.some(binding=>!observationSet.has(binding.left_observation_ref)||!observationSet.has(binding.right_observation_ref)))throw new Error("GOVERNED_ACQUISITION_TEMPORAL_BINDING_SCOPE_MISMATCH");const representationSet=new Set(observations.map(observation=>observation.source.kind==="PERSISTENT_REPRESENTATION"?observation.source.representation.representation_id:"").filter(Boolean));if(input.representation_relationships.some(relationship=>!representationSet.has(relationship.source_representation_id)||!representationSet.has(relationship.target_representation_id)))throw new Error("GOVERNED_ACQUISITION_REPRESENTATION_RELATIONSHIP_SCOPE_MISMATCH");
 const composed=await composeExistingObservedOperationalRealityV1({version:1,tenant_id:tenant,evaluation_scope:input.evaluation_scope,observations,temporal_bindings:input.temporal_bindings,representation_relationships:input.representation_relationships,coverage:input.coverage}),admitted_governed_facts=[...facts].sort((a,b)=>a.fact_id.localeCompare(b.fact_id)),admitted_governed_fact_refs=admitted_governed_facts.map(fact=>fact.fact_id),admitted_observation_refs=observations.map(observation=>observation.observation_ref).sort(),provenance_refs=adapter_execution_evidence.map(evidence=>`acquisition:${evidence.acquisition_reference}`).sort(),causal_lineage_refs=[...adapter_execution_evidence.map(evidence=>evidence.acquisition_id),composed.alignment.alignment_id,composed.canonical_reality.composition_id].sort(),partial={version:1 as const,tenant_id:tenant,company_id:company,request_id:request,scope_id:scope.scope_id,scope_digest:scope.scope_digest,evidence_as_of:input.evidence_as_of,evidence_selection_ref:input.evidence_selection_ref,source_snapshot_ref:input.source_snapshot_ref,adapter_results,adapter_execution_evidence,admitted_governed_facts,admitted_governed_fact_refs,admitted_observation_refs,observation_breadth:composed.observation_breadth,alignment:composed.alignment,canonical_reality:composed.canonical_reality,provenance_refs,causal_lineage_refs,observational_only:true as const,recommended:false as const,executable:false as const,grants_authority:false as const,grants_execution:false as const},batch_digest=await sha(resultSemantic({...partial,batch_id:"",batch_digest:"",digest_algorithm:"SHA-256"}));
 for (const check of revalidate) await check();
 return freeze({...partial,batch_id:`governed-acquisition-evaluation-batch:sha256:${batch_digest}`,batch_digest,digest_algorithm:"SHA-256"as const})
}

export async function verifyGovernedAcquisitionEvaluationResultV1(value:GovernedAcquisitionEvaluationResultV1):Promise<void>{await verifyCanonicalOperationalRealityCompositionV1(value.canonical_reality);await Promise.all(value.admitted_governed_facts.map(verifyFact));const refs=value.admitted_governed_facts.map(fact=>fact.fact_id);if(canonical(refs)!==canonical(value.admitted_governed_fact_refs)||value.canonical_reality.composition_id!==value.causal_lineage_refs.find(ref=>ref===value.canonical_reality.composition_id)||value.canonical_reality.company_id!==value.company_id||value.canonical_reality.request_id!==value.request_id||value.canonical_reality.scope_id!==value.scope_id||value.canonical_reality.scope_digest!==value.scope_digest||value.canonical_reality.evidence_as_of!==value.evidence_as_of||value.canonical_reality.evidence_selection_ref!==value.evidence_selection_ref||value.canonical_reality.source_snapshot_ref!==value.source_snapshot_ref)throw new Error("GOVERNED_ACQUISITION_RESULT_BOUNDARY_INVALID");const digest=await sha(resultSemantic(value));if(value.batch_digest!==digest||value.batch_id!==`governed-acquisition-evaluation-batch:sha256:${digest}`||value.digest_algorithm!=="SHA-256"||value.observational_only!==true||value.recommended!==false||value.executable!==false||value.grants_authority!==false||value.grants_execution!==false)throw new Error("GOVERNED_ACQUISITION_RESULT_INTEGRITY_INVALID")}

export async function retrieveCanonicalAdmittedGovernedFactV1(result:GovernedAcquisitionEvaluationResultV1,canonicalEvidenceRef:string):Promise<Readonly<{fact:GovernedOperationsFactV1;cognition_eligible:boolean;canonical_evidence_ref:string;canonical_reality_ref:string;canonical_reality_digest:string}>>{await verifyGovernedAcquisitionEvaluationResultV1(result);const ref=required(canonicalEvidenceRef,"GOVERNED_ACQUISITION_CANONICAL_EVIDENCE_REQUIRED"),evidence=result.canonical_reality.structured_evidence.find(item=>item.evidence_ref===ref),group=result.canonical_reality.semantic_groups.find(item=>item.evidence_refs.includes(ref));if(!evidence||!result.canonical_reality.evidence_refs.includes(ref)||!result.admitted_observation_refs.includes(ref)||!group)throw new Error("GOVERNED_ACQUISITION_CANONICAL_EVIDENCE_NOT_ADMITTED");const fact=result.admitted_governed_facts.find(item=>item.fact_id===ref);if(!fact||evidence.structured_observation?.observation_ref!==fact.fact_id||!evidence.causal_lineage_refs.includes(fact.fact_id)||!evidence.causal_lineage_refs.includes(fact.fact_digest)||!result.adapter_execution_evidence.some(item=>item.governed_fact_refs.includes(fact.fact_id)&&item.observation_refs.includes(ref)))throw new Error("GOVERNED_ACQUISITION_CANONICAL_FACT_LINEAGE_INVALID");return freeze({fact,cognition_eligible:group.status!=="UNRESOLVED_CONFLICT"&&(group.status!=="GOVERNED_RESOLVED"||group.selected_evidence_ref===ref),canonical_evidence_ref:ref,canonical_reality_ref:result.canonical_reality.composition_id,canonical_reality_digest:result.canonical_reality.composition_digest})}
