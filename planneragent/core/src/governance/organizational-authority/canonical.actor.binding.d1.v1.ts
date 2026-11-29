import { identifier } from '../../operational-identity/contracts/identifiers.v1';
import {
	OAG_AUTHORITY_POLICY_ID_V1,
	OagCanonicalErrorV1,
	type CanonicalActorBindingV1,
} from './organizational.authority.contracts.v1';
import { CanonicalOrganizationalAuthorityD1V1 } from './organizational.authority.d1.v1';
import { buildCanonicalActorBindingV1, semanticReferenceV1 } from './organizational.authority.runtime.v1';

type VerifiedParticipationBindingV1 = Readonly<{
	principal_id: string;
	membership_id: string;
	tenant_id: string;
	company_id: string;
	as_of: string;
}>;

type ActorBindingRow = {
	binding_id: string;
	actor_id: string;
	effective_from: string;
	policy_id: string;
	binding_reference: string;
	causal_references_json: string;
	membership_activated_at: string;
};

function isCanonicalInstant(value: string): boolean {
	return Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

/** Resolve an identity binding from verified OIR context. Authority proof resolution is separate. */
export async function resolveCanonicalActorBindingV1(
	db: D1Database,
	{ principal_id, membership_id, tenant_id, company_id, as_of }: VerifiedParticipationBindingV1,
): Promise<CanonicalActorBindingV1 | null> {
	if (![principal_id, membership_id, tenant_id, company_id].every(id => typeof id === 'string' && id.trim()) ||
		!isCanonicalInstant(as_of)) return null;

	let state;
	try {
		state = await new CanonicalOrganizationalAuthorityD1V1(db).resolveCurrentState(tenant_id, company_id);
	} catch (error) {
		if (error instanceof OagCanonicalErrorV1 || error instanceof SyntaxError) return null;
		throw error;
	}
	if (!state || !isCanonicalInstant(state.graph.effective_from) || state.graph.effective_from > as_of) return null;

	const { results } = await db.prepare(`
		SELECT b.binding_id, b.actor_id, b.effective_from, b.policy_id, b.binding_reference,
			b.causal_references_json, m.activated_at AS membership_activated_at
		FROM oag_can_actor_bindings b
		JOIN oag_can_graph_references ref ON ref.kind = 'ACTOR_BINDING' AND ref.identity = b.binding_id
		JOIN oir_principals p ON p.principal_id = b.principal_id AND p.lifecycle_state = 'ACTIVE'
		JOIN oir_organization_memberships m ON m.membership_id = b.membership_id
			AND m.principal_id = b.principal_id AND m.company_id = b.company_id AND m.lifecycle_state = 'ACTIVE'
		JOIN oir_tenant_company_ownership o ON o.company_id = b.company_id AND o.tenant_id = b.tenant_id
			AND o.effective_from <= ?1 AND (o.effective_until IS NULL OR o.effective_until > ?1)
		WHERE ref.graph_version_id = ?2
			AND b.principal_id = ?3 AND b.membership_id = ?4 AND b.tenant_id = ?5 AND b.company_id = ?6
			AND NOT EXISTS (
				SELECT 1 FROM oir_tenant_company_ownership other
				WHERE other.company_id = b.company_id AND other.tenant_id <> b.tenant_id
					AND other.effective_from <= ?1 AND (other.effective_until IS NULL OR other.effective_until > ?1)
			)
			AND NOT EXISTS (
				SELECT 1 FROM oag_can_transitions t
				WHERE (t.subject_kind = 'ACTOR_BINDING' AND t.subject_id = b.binding_id)
					OR (t.subject_kind = 'GRAPH' AND t.subject_id = ref.graph_version_id)
			)
	`).bind(as_of, state.graph.graph_version_id, principal_id, membership_id, tenant_id, company_id).all<ActorBindingRow>();

	if (results.some(row => !isCanonicalInstant(row.effective_from) || !isCanonicalInstant(row.membership_activated_at))) return null;
	const candidates = results.filter(row => row.effective_from <= as_of && row.membership_activated_at <= as_of);
	const row = candidates[0];
	if (candidates.length !== 1 || !row || row.policy_id !== OAG_AUTHORITY_POLICY_ID_V1 || !row.binding_reference.trim()) {
		return null;
	}

	let binding: CanonicalActorBindingV1;
	try {
		const causal_references: unknown = JSON.parse(row.causal_references_json);
		if (!Array.isArray(causal_references) || !causal_references.every(ref => typeof ref === 'string' && ref.trim())) return null;
		binding = buildCanonicalActorBindingV1({
			version: 1,
			tenant_id,
			binding: {
				version: 1,
				oag_actor_binding_id: identifier('OagActorBindingId', row.binding_id),
				oag_actor_id: identifier('OagActorId', row.actor_id),
				principal_id: identifier('PrincipalId', principal_id),
				membership_id: identifier('MembershipId', membership_id),
				company_id: identifier('CompanyId', company_id),
				lifecycle_state: 'ACTIVE',
				bound_at: row.effective_from,
				binding_reference: row.binding_reference,
			},
			effective_from: row.effective_from,
			policy_id: OAG_AUTHORITY_POLICY_ID_V1,
			causal_references,
		}, {
			principal_id, membership_id, tenant_id, company_id,
			principal_state: 'ACTIVE', membership_state: 'ACTIVE', resolved_tenant_id: tenant_id,
		});
	} catch {
		return null;
	}

	const reference = semanticReferenceV1('ACTOR_BINDING', row.binding_id, binding);
	return state.references.some(ref => ref.kind === reference.kind && ref.identity === reference.identity &&
		ref.semantic_digest === reference.semantic_digest) ? binding : null;
}
