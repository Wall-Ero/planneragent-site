import { createHash } from 'node:crypto';
import type { OperationalSignalScopeBindingV1 } from '../../cockpit/operational.signal.evaluation.scope.v1';
import type { ResolvedOperationalParticipationContextV1 } from '../../operational-identity/contracts/track-a.v1';
import type { OrganizationalResponsibilityScopeV1 } from '../../operational-identity/contracts/track-b.v1';
import {
	retrieveCanonicalDocumentaryEvidenceV1,
	type CanonicalDocumentaryEvidenceRetentionV1,
} from '../../reality/canonical.documentary.evidence.retention.v1';
import { deepFreeze } from '../organizational-representation/organizational.representation.policy.v1';
import { resolveCanonicalActorBindingV1 } from './canonical.actor.binding.d1.v1';
import type { CanonicalEffectiveOperationalAuthorityProofV1 } from './effective.authority.proof.contracts.v1';
import { D1EffectiveAuthorityProofStoreV1 } from './effective.authority.proof.d1.v1';
import { EffectiveOperationalAuthorityProofRuntimeV1 } from './effective.authority.proof.runtime.v1';
import { scopeWithinV1 } from './organizational.authority.runtime.v1';

type DocumentaryRequestV1 = Readonly<{
	correlation_id: string;
	as_of: string;
	requested_scope: OrganizationalResponsibilityScopeV1;
	expected_authority_proof_ref?: string;
}>;

export type SyntheticDocumentaryAdmissionV1 = Readonly<{
	admission_ref: string;
	documentary_ref: string;
	expected_sha256: string;
	requested_scope: OrganizationalResponsibilityScopeV1;
	evaluation_scope: OperationalSignalScopeBindingV1;
	retention_id: string;
	retention: CanonicalDocumentaryEvidenceRetentionV1;
}>;

type SyntheticDocumentarySourcesV1 = Readonly<{
	mode: 'SYNTHETIC_OFFLINE_ONLY';
	find(query: Readonly<Pick<DocumentaryRequestV1, 'correlation_id' | 'requested_scope'> & {
		tenant_id: string;
		company_id: string;
	}>): Promise<readonly SyntheticDocumentaryAdmissionV1[]>;
}>;

const ref = (value: string) => typeof value === 'string' && /^[^\s\u0000-\u001f\u007f]+$/u.test(value);
const instant = (value: string) => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');

// The OAG runtime rederives the digest from current state. Also bind the fields read
// from storage to that digest, including the proof ID and expiry used by this resolver.
function matchesProofRecord(p: CanonicalEffectiveOperationalAuthorityProofV1): boolean {
	const {
		authority_source_class, authority_basis, oag_actor_id, oag_actor_binding_id, principal_id, membership_id,
		tenant_id, company_id, root_reference, responsibility_references, declaration_version_ids, confirmation_chain_id,
		confirmation_chain_references, graph_version, graph_digest, delegation_references, effective_scope, policy_id,
		policy_version, policy_numeric_version, issued_at, expires_at, eligibility_state, invalidation_reasons,
		correlation_id, causal_references,
	} = p;
	const semantic = {
		authority_source_class, authority_basis, oag_actor_id, oag_actor_binding_id, principal_id, membership_id,
		tenant_id, company_id, root_reference, responsibility_references, declaration_version_ids, confirmation_chain_id,
		confirmation_chain_references, graph_version, graph_digest, delegation_references, effective_scope, policy_id,
		policy_version, policy_numeric_version, issued_at, expires_at, eligibility_state, invalidation_reasons,
		correlation_id, causal_references,
	};
	const authority_proof_id = `oag-authority-proof:sha256:${digest(semantic)}`;
	return p.authority_proof_id === authority_proof_id && p.proof_digest === digest({ authority_proof_id, ...semantic });
}

/** Resolve a documentary reference from verified OIR context and a server-selected read scope. */
export async function resolveDocumentaryAuthorityBindingV1(
	db: D1Database,
	participation: ResolvedOperationalParticipationContextV1,
	request: DocumentaryRequestV1,
	sources: SyntheticDocumentarySourcesV1,
) {
	const { principal_id, membership_id, owning_tenant_id: tenant_id, selected_company_id: company_id,
		participation_context_id, resolved_at } = participation;
	const { as_of, correlation_id } = request;
	if (sources.mode !== 'SYNTHETIC_OFFLINE_ONLY' || participation.version !== 1 ||
		!ref(participation_context_id) || !ref(correlation_id) || !instant(as_of) || !instant(resolved_at) || resolved_at > as_of) return null;

	try {
		const requested_scope = deepFreeze(structuredClone(request.requested_scope));
		if (!ref(requested_scope.domain) || !requested_scope.scopes.length || !requested_scope.scopes.every(ref) ||
			requested_scope.intents.length !== 1 || requested_scope.intents[0] !== 'INFORM') return null;

		const actor = await resolveCanonicalActorBindingV1(db, { principal_id, membership_id, tenant_id, company_id, as_of });
		if (!actor) return null;
		const { oag_actor_id, oag_actor_binding_id } = actor.binding;
		const proof = await new EffectiveOperationalAuthorityProofRuntimeV1(new D1EffectiveAuthorityProofStoreV1(db))
			.resolveCurrentEffectiveOperationalAuthorityProofV1({
				version: 1, oag_actor_id, principal_id, tenant_id, company_id, as_of, correlation_id,
				requested_domain: requested_scope.domain, requested_scope, causal_references: [participation_context_id],
			});
		if (proof.version !== 1 ||
          (request.expected_authority_proof_ref !== undefined && proof.authority_proof_id !== request.expected_authority_proof_ref) ||
          proof.principal_id !== principal_id || proof.membership_id !== membership_id ||
			proof.oag_actor_id !== oag_actor_id || proof.oag_actor_binding_id !== oag_actor_binding_id ||
			proof.tenant_id !== tenant_id || proof.company_id !== company_id || proof.eligibility_state !== 'ELIGIBLE' ||
			proof.invalidation_reasons.length || !instant(proof.issued_at) || !instant(proof.expires_at) ||
			proof.issued_at > as_of || proof.expires_at <= as_of || !scopeWithinV1(requested_scope, proof.effective_scope) ||
			!matchesProofRecord(proof)) return null;

		const candidates = await sources.find(Object.freeze({ tenant_id, company_id, requested_scope, correlation_id }));
		if (!Array.isArray(candidates) || candidates.length !== 1 || !candidates[0]) return null;
		const source = structuredClone(candidates[0]) as SyntheticDocumentaryAdmissionV1;
		const { admission_ref, documentary_ref, expected_sha256, evaluation_scope, retention_id } = source;
		const { scope, evidence_as_of, evaluated_at } = evaluation_scope;
		if (!ref(admission_ref) || !ref(documentary_ref) || !ref(retention_id) || !/^[a-f0-9]{64}$/u.test(expected_sha256) ||
			!scopeWithinV1(requested_scope, source.requested_scope) || !scopeWithinV1(source.requested_scope, requested_scope) ||
			scope.scope_type !== 'REQUEST_DATASET' || scope.company_id !== company_id || scope.domain !== requested_scope.domain ||
			scope.request_id !== correlation_id || scope.evidence_selection_ref !== admission_ref ||
			!instant(evidence_as_of) || !instant(evaluated_at) || evaluated_at > as_of) return null;

		const { entry } = await retrieveCanonicalDocumentaryEvidenceV1(source.retention, documentary_ref, {
			tenant_id, evaluation_scope, retention_id, composition: null,
		});
		if (entry.source_document_digest !== expected_sha256) return null;
		return deepFreeze({
			mode: 'SYNTHETIC_OFFLINE_ONLY', tenant_id, company_id, correlation_id, requested_scope,
			admission_ref, documentary_ref, expected_sha256, retention_id, source_snapshot_ref: scope.source_snapshot_ref,
			source_identity_ref: entry.original_source_identity_ref, provenance_refs: [...entry.introduction.provenance_refs],
			authority_proof_ref: proof.authority_proof_id, observational_only: true,
			grants_authority: false, grants_execution: false,
		} as const);
	} catch {
		return null;
	}
}
