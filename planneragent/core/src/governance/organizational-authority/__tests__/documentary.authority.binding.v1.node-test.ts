import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1 } from '../../../cockpit/operational.signal.evaluation.scope.v1';
import { identifier } from '../../../operational-identity/contracts/identifiers.v1';
import { createCanonicalDocumentaryEvidenceRetentionV1 } from '../../../reality/canonical.documentary.evidence.retention.v1';
import { classifyGovernedOperationalEvidenceV1 } from '../../../reality/governed.operational.representation.v1';
import { resolveDocumentaryAuthorityBindingV1, type SyntheticDocumentaryAdmissionV1 } from '../documentary.authority.binding.v1';
import { buildGraphVersionV1, semanticReferenceV1 } from '../organizational.authority.runtime.v1';

const issued = '2026-11-29T09:00:00.000Z', at = '2026-11-29T09:15:00.000Z', expiry = '2026-11-29T10:00:00.000Z';
const tenant = identifier('TenantId', 'tenant:fixture'), company = identifier('CompanyId', 'company:fixture');
const principal = identifier('PrincipalId', 'principal:fixture'), member = identifier('MembershipId', 'membership:fixture');
const actor = 'actor:fixture', binding = 'binding:fixture', v1 = 'OAG_AUTHORITY_POLICY_V1', v2 = 'OAG_AUTHORITY_POLICY_V2';
const context = {
	version: 1, principal_id: principal, membership_id: member, selected_company_id: company, owning_tenant_id: tenant,
	participation_context_id: identifier('ParticipationContextId', 'participation:fixture'),
	session_id: identifier('SessionId', 'session:fixture'), resolved_at: at,
} as const;
const scope = {
	domain: 'fixture.documentary', intents: ['INFORM'], scopes: ['fixture:documentary'], limits: [],
	team_or_subordinate_actor_ids: [], operational_constraints: [],
} as const;
const migrations = ['0007_oir_track_a_persistence.sql', '0028_canonical_organizational_authority.sql',
	'0029_authority_policy_v2_and_effective_proofs.sql'].map(name => readFileSync(`migrations/${name}`, 'utf8'));
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function fixture(t: TestContext, variant: Partial<{
	missingActor: boolean; missingProof: boolean; transition: 'REVOKED' | 'SUPERSEDED'; proofId: string;
	proofMember: string; proofTenant: string; proofCompany: string; proofExpires: string; now: string;
}> = {}) {
	const sql = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
	t.after(() => sql.close());
	// Seed only the OIR/OAG slice. The synthetic root's upstream ORPA eligibility is outside this fixture.
	for (const migration of migrations) sql.exec(migration);
	const insert = (table: string, ...values: SQLInputValue[]) =>
		sql.prepare(`INSERT INTO ${table} VALUES (${values.map(() => '?').join(',')})`).run(...values);
	insert('oir_principals', principal, 'HUMAN', 'ACTIVE', issued);
	insert('oir_companies', company, 'ACTIVE', issued);
	insert('oir_tenants', tenant, 'ACTIVE', issued);
	insert('oir_tenant_company_ownership', company, tenant, issued, null, 'ownership:fixture');
	insert('oir_organization_memberships', member, principal, company, 'REQUESTED', issued, 'request:fixture', null, null, null, null);
	sql.prepare("UPDATE oir_organization_memberships SET lifecycle_state='ACTIVE', activated_at=?, activation_reference='activation:fixture' WHERE membership_id=?").run(issued, member);
	const policy = [issued, null, 'CURRENT_ORPA_PLATFORM_ONBOARDING_REPRESENTATION', 'ONE_QUALIFYING_CURRENT_ROOT',
		'ONE_QUALIFYING_CURRENT_AUTHORITY', 1] as const;
	insert('oag_can_policies', v1, 1, 1, ...policy, 'EARLIEST_SOURCE_VALIDITY_AND_CURRENT_STATE', 'NO_GRANDFATHERING', 'policy:fixture', '[]', null, null);
	insert('oag_can_policies', v2, 2, 2, ...policy, 'BOUNDED_BY_POLICY_AND_SOURCE_VALIDITY', 'NO_GRANDFATHERING', 'policy:fixture', '[]', 3600, v1);
	const bindingRef = semanticReferenceV1('ACTOR_BINDING', binding, {
		version: 1, tenant_id: tenant, binding: {
			version: 1, oag_actor_binding_id: binding, oag_actor_id: actor, principal_id: principal,
			membership_id: member, company_id: company, lifecycle_state: 'ACTIVE', bound_at: issued, binding_reference: 'oir:fixture',
		}, effective_from: issued, policy_id: v1, causal_references: [],
	});
	const root = 'root:fixture', responsibility = 'responsibility:fixture', chain = 'chain:fixture', declaration = 'declaration:fixture';
	const graph = buildGraphVersionV1({
		version: 1, tenant_id: tenant, company_id: company, policy_id: v2, effective_from: issued, correlation_id: 'graph:fixture',
		causal_references: [], state_references: [bindingRef, semanticReferenceV1('ROOT', root, root),
			semanticReferenceV1('RESPONSIBILITY', responsibility, responsibility), semanticReferenceV1('CONFIRMATION', chain, chain)],
	});
	const graphId = graph.graph_version_id, scopeJson = JSON.stringify(scope);
	insert('oag_can_graph_versions', graphId, tenant, company, v2, graph.graph_digest, issued, 'graph:fixture', '[]');
	for (const ref of graph.state_references) {
		insert('oag_can_graph_references', graphId, ref.kind, ref.identity, ref.semantic_digest);
	}
	if (!variant.missingActor) insert('oag_can_actor_bindings', binding, 1, actor, principal, member, tenant, company, issued, v1, 'oir:fixture', '[]');
	insert('oag_can_roots', root, tenant, company, actor, binding, principal, member, scope.domain, scopeJson, issued, null,
		'eligibility:fixture', 'authority:fixture', 'legal:fixture', 'company-binding:fixture', v1, graphId, '[]');
	insert('oag_can_responsibilities', responsibility, declaration, tenant, company, actor, scopeJson, issued, null, 'ACTIVE', chain, v1, '[]');
	insert('oag_can_confirmation_chains', chain, actor, tenant, company, declaration, '[]', scopeJson, graphId, root, actor,
		responsibility, v1, issued, null, '[]', '[]');
	if (variant.transition) insert('oag_can_transitions', 'transition:fixture', 'ROOT', root, variant.transition, null, at, 'revocation:fixture', '[]');
	// A pre-existing synthetic proof row is seeded without calling the runtime issuance path.
	const causes = [chain, graphId, responsibility, root].sort();
	const semantic = {
		authority_source_class: 'ORGANIZATIONAL_OPERATIONAL_AUTHORITY', authority_basis: 'DIRECT', oag_actor_id: actor,
		oag_actor_binding_id: binding, principal_id: principal, membership_id: member, tenant_id: tenant, company_id: company,
		root_reference: root, responsibility_references: [responsibility], declaration_version_ids: [declaration],
		confirmation_chain_id: chain, confirmation_chain_references: [chain], graph_version: graphId, graph_digest: graph.graph_digest,
		delegation_references: [], effective_scope: scope, policy_id: v2, policy_version: v2, policy_numeric_version: 2,
		issued_at: issued, expires_at: expiry, eligibility_state: 'ELIGIBLE', invalidation_reasons: [],
		correlation_id: 'proof:fixture', causal_references: causes,
	};
	const proofId = `oag-authority-proof:sha256:${hash(semantic)}`;
	if (!variant.missingProof) {
		insert('oag_can_authority_proofs', variant.proofId ?? proofId, 1, hash({ authority_proof_id: proofId, ...semantic }),
			semantic.authority_source_class, 'DIRECT', actor, binding, principal, variant.proofMember ?? member,
			variant.proofTenant ?? tenant, variant.proofCompany ?? company, root, JSON.stringify([responsibility]),
			JSON.stringify([declaration]), chain, '[]', graphId, graph.graph_digest, v2, 2, scopeJson, issued,
			variant.proofExpires ?? expiry, 'ELIGIBLE', '[]', semantic.correlation_id, JSON.stringify(causes));
	}
	sql.exec('PRAGMA foreign_keys=ON');
	const db = {
		prepare(query: string) {
			const statement = sql.prepare(query);
			const bind = (...args: SQLInputValue[]) => ({
				first: async () => statement.get(...args) ?? null, all: async () => ({ results: statement.all(...args) }),
				run: async () => {
					assert.match(query, /^INSERT INTO oag_can_authority_proof_audit_events /u);
					return statement.run(...args);
				},
			});
			return { ...bind(), bind };
		},
	} as unknown as D1Database;
	const now = variant.now ?? at;
	const requestId = 'correlation:fixture', admission_ref = 'admission:fixture', documentary_ref = 'source:fixture';
	const digest = 'a'.repeat(64);
	const evaluation_scope = await bindOperationalSignalsToScopeV1({
		request_id: requestId, company_id: company, evidence_as_of: issued, evaluated_at: now,
		scope: await createOperationalSignalEvaluationScopeV1({
			version: 1, scope_type: 'REQUEST_DATASET', request_id: requestId, company_id: company,
			domain: scope.domain, evidence_selection_ref: admission_ref, source_snapshot_ref: 'snapshot:fixture',
		}),
	});
	const introduction = classifyGovernedOperationalEvidenceV1({
		version: 1, evidence_ref: documentary_ref, evidence_kind: 'CSV',
		provenance_refs: ['capture:fixture'], causal_lineage_refs: ['lineage:fixture'],
	});
	assert.equal(introduction.introduction_mode, 'REQUEST_BOUND_AD_HOC');
	const retention = await createCanonicalDocumentaryEvidenceRetentionV1({
		tenant_id: tenant, evaluation_scope, composition: null, selected_entries: [{
			documentary_ref, introduction, source_document_digest: digest, original_source_identity_ref: 'origin:fixture',
			source_observation_time: { kind: 'UNKNOWN' }, documentary_acquired_at: issued,
		}],
	});
	const source = { admission_ref, documentary_ref, expected_sha256: digest, requested_scope: scope, evaluation_scope,
		retention, retention_id: retention.retention_id } satisfies SyntheticDocumentaryAdmissionV1;
	let reads = 0;
	const resolve = (
		entries: readonly SyntheticDocumentaryAdmissionV1[] = [source],
		requested = scope as Parameters<typeof resolveDocumentaryAuthorityBindingV1>[2]['requested_scope'],
		participation = context,
	) => resolveDocumentaryAuthorityBindingV1(db, participation, {
		as_of: now, correlation_id: requestId, requested_scope: requested,
	}, { mode: 'SYNTHETIC_OFFLINE_ONLY', find: async query => {
		assert.deepEqual(query, { tenant_id: tenant, company_id: company, requested_scope: scope, correlation_id: requestId });
		reads++;
		return entries;
	} });
	return { resolve, source, reads: () => reads, audits: () =>
		sql.prepare('SELECT event_kind, outcome FROM oag_can_authority_proof_audit_events').all() };
}

test('binds the authorized synthetic source with verified provenance and no grants', async t => {
	const f = await fixture(t);
	const result = await f.resolve();
	assert.ok(result);
	assert.equal(result.documentary_ref, f.source.documentary_ref);
	assert.equal(result.expected_sha256, f.source.expected_sha256);
	assert.deepEqual(result.provenance_refs, ['capture:fixture']);
	assert.equal(result.retention_id, f.source.retention_id);
	assert.equal(result.grants_authority, false);
	assert.equal(result.grants_execution, false);
	assert.ok(Object.isFrozen(result) && Object.isFrozen(result.requested_scope.scopes));
	assert.equal(f.reads(), 1);
	assert.deepEqual(f.audits(), []);
});

for (const [name, variant, deniedAudit] of [
	['actor missing', { missingActor: true }, false],
	['proof missing', { missingProof: true }, true],
	['proof expired', { now: expiry }, true],
	['authority revoked', { transition: 'REVOKED' }, true],
	['authority superseded', { transition: 'SUPERSEDED' }, true],
	['proof ID substituted', { proofId: 'substituted:proof' }, false],
	['proof expiry extended', { now: expiry, proofExpires: '2026-11-29T11:00:00.000Z' }, false],
	['wrong proof membership', { proofMember: 'membership:other' }, false],
	['wrong proof tenant', { proofTenant: 'tenant:other' }, true],
	['wrong proof company', { proofCompany: 'company:other' }, true],
] as const) {
	test(`denies ${name} before source access`, async t => {
		const f = await fixture(t, variant);
		assert.equal(await f.resolve(), null);
		assert.equal(f.reads(), 0);
		assert.deepEqual(f.audits().map(row => ({ ...row })), deniedAudit ? [{ event_kind: 'PROOF_DENIED', outcome: 'DENIED' }] : []);
	});
}

test('denies insufficient scope and a mismatched verified membership before source access', async t => {
	const f = await fixture(t);
	assert.equal(await f.resolve(undefined, { ...scope, scopes: ['fixture:other'] }), null);
	assert.equal(await f.resolve(undefined, scope, { ...context, membership_id: identifier('MembershipId', 'membership:other') }), null);
	assert.equal(f.reads(), 0);
});

test('rejects missing, ambiguous or invalid admissions and mismatched retention', async t => {
	const f = await fixture(t);
	for (const entries of [[], [f.source, f.source], [{ ...f.source, documentary_ref: ' ' }],
		[{ ...f.source, expected_sha256: 'bad' }], [{ ...f.source, expected_sha256: 'b'.repeat(64) }],
		[{ ...f.source, admission_ref: 'admission:other' }], [{ ...f.source, retention_id: 'retention:other' }]]) {
		assert.equal(await f.resolve(entries), null);
	}
	assert.equal(f.reads(), 7);
	assert.deepEqual(f.audits(), []);
});
