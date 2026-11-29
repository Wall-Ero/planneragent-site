import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { identifier } from '../../../operational-identity/contracts/identifiers.v1';
import { resolveCanonicalActorBindingV1 } from '../canonical.actor.binding.d1.v1';
import { D1EffectiveAuthorityProofStoreV1 } from '../effective.authority.proof.d1.v1';
import { EffectiveOperationalAuthorityProofRuntimeV1 } from '../effective.authority.proof.runtime.v1';
import { CanonicalOrganizationalAuthorityD1V1 } from '../organizational.authority.d1.v1';
import { buildGraphVersionV1, semanticReferenceV1 } from '../organizational.authority.runtime.v1';

const from = '2026-11-27T09:00:00.000Z';
const request = {
	principal_id: identifier('PrincipalId', 'principal:1'),
	membership_id: identifier('MembershipId', 'membership:1'),
	company_id: identifier('CompanyId', 'company:1'),
	tenant_id: 'tenant:1',
	as_of: '2026-11-27T10:00:00.000Z',
};
const migrations = [
	'0007_oir_track_a_persistence.sql',
	'0021_legal_entity_verification.sql',
	'0022_organizational_representation_authority.sql',
	'0028_canonical_organizational_authority.sql',
	'0029_authority_policy_v2_and_effective_proofs.sql',
].map(name => readFileSync(`migrations/${name}`, 'utf8'));

function binding(actor = 'actor:1', effective_from = from) {
	return {
		version: 1,
		tenant_id: request.tenant_id,
		binding: {
			version: 1,
			oag_actor_binding_id: identifier('OagActorBindingId', `binding:${actor}`),
			oag_actor_id: identifier('OagActorId', actor),
			principal_id: request.principal_id,
			membership_id: request.membership_id,
			company_id: request.company_id,
			lifecycle_state: 'ACTIVE',
			bound_at: effective_from,
			binding_reference: 'oir:test-binding',
		},
		effective_from,
		policy_id: 'OAG_AUTHORITY_POLICY_V1',
		causal_references: ['test:lineage'],
	} as const;
}

function reference(value: ReturnType<typeof binding>) {
	return semanticReferenceV1('ACTOR_BINDING', value.binding.oag_actor_binding_id, value);
}

function fixture(t: TestContext) {
	const sqlite = new DatabaseSync(':memory:');
	t.after(() => sqlite.close());
	for (const migration of migrations) sqlite.exec(migration);
	sqlite.exec(`
		INSERT INTO oir_principals VALUES ('principal:1', 'HUMAN', 'ACTIVE', '${from}');
		INSERT INTO oir_tenants VALUES ('tenant:1', 'ACTIVE', '${from}');
		INSERT INTO oir_companies VALUES ('company:1', 'ACTIVE', '${from}');
		INSERT INTO oir_tenant_company_ownership VALUES ('company:1', 'tenant:1', '${from}', NULL, 'ownership:1');
		INSERT INTO oir_organization_memberships
			(membership_id, principal_id, company_id, lifecycle_state, created_at, invitation_or_request_reference)
			VALUES ('membership:1', 'principal:1', 'company:1', 'REQUESTED', '${from}', 'request:1');
		UPDATE oir_organization_memberships SET lifecycle_state = 'ACTIVE', activation_reference = 'activation:1',
			activated_at = '${from}' WHERE membership_id = 'membership:1';
		INSERT INTO oag_can_policies VALUES
			('OAG_AUTHORITY_POLICY_V1', 1, 1, '${from}', NULL, 'CURRENT_ORPA_PLATFORM_ONBOARDING_REPRESENTATION',
			 'ONE_QUALIFYING_CURRENT_ROOT', 'ONE_QUALIFYING_CURRENT_AUTHORITY', 1,
			 'EARLIEST_SOURCE_VALIDITY_AND_CURRENT_STATE', 'NO_GRANDFATHERING', 'correlation:1', '[]', NULL, NULL),
			('OAG_AUTHORITY_POLICY_V2', 2, 2, '${from}', NULL, 'CURRENT_ORPA_PLATFORM_ONBOARDING_REPRESENTATION',
			 'ONE_QUALIFYING_CURRENT_ROOT', 'ONE_QUALIFYING_CURRENT_AUTHORITY', 1,
			 'BOUNDED_BY_POLICY_AND_SOURCE_VALIDITY', 'NO_GRANDFATHERING', 'correlation:1', '[]', 3600,
			 'OAG_AUTHORITY_POLICY_V1');
	`);
	const db = {
		prepare(sql: string) {
			assert.match(sql, /^\s*SELECT\b/iu, 'resolver and proof readback only use SELECT');
			const statement = sqlite.prepare(sql);
			const bound = (...args: SQLInputValue[]) => ({
				all: async () => ({ results: statement.all(...args) }),
				first: async () => statement.get(...args) ?? null,
			});
			return { ...bound(), bind: bound };
		},
	} as unknown as D1Database;
	function seed(bindings: readonly ReturnType<typeof binding>[], references = bindings.map(reference), effective_from = from) {
		for (const value of bindings) {
			const b = value.binding;
			sqlite.prepare('INSERT INTO oag_can_actor_bindings VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
				b.oag_actor_binding_id, b.version, b.oag_actor_id, b.principal_id, b.membership_id, value.tenant_id,
				b.company_id, value.effective_from, value.policy_id, b.binding_reference, JSON.stringify(value.causal_references),
			);
		}
		if (!references.length) return;
		const graph = buildGraphVersionV1({
			version: 1, tenant_id: request.tenant_id, company_id: request.company_id, effective_from,
			policy_id: 'OAG_AUTHORITY_POLICY_V2', state_references: references, correlation_id: 'correlation:1', causal_references: [],
		});
		sqlite.prepare('INSERT INTO oag_can_graph_versions VALUES (?,?,?,?,?,?,?,?)').run(
			graph.graph_version_id, graph.tenant_id, graph.company_id, graph.policy_id, graph.graph_digest,
			graph.effective_from, graph.correlation_id, '[]',
		);
		for (const ref of graph.state_references) {
			sqlite.prepare('INSERT INTO oag_can_graph_references VALUES (?,?,?,?)').run(
				graph.graph_version_id, ref.kind, ref.identity, ref.semantic_digest,
			);
		}
	}
	return { db, seed, sqlite };
}

test('resolves one current canonical binding with immutable lineage and no writes', async t => {
	const { db, seed, sqlite } = fixture(t);
	const expected = binding();
	seed([expected]);
	const before = sqlite.prepare('SELECT total_changes() count').get();
	const result = await resolveCanonicalActorBindingV1(db, request);
	assert.deepEqual(result, expected);
	assert.ok(result && Object.isFrozen(result) && Object.isFrozen(result.binding) && Object.isFrozen(result.causal_references));
	assert.deepEqual(sqlite.prepare('SELECT total_changes() count').get(), before);
});

test('denies when the binding row is absent despite a graph reference', async t => {
	const { db, seed } = fixture(t);
	seed([], [reference(binding())]);
	assert.equal(await resolveCanonicalActorBindingV1(db, request), null);
});

test('denies two applicable actor bindings', async t => {
	const { db, seed } = fixture(t);
	seed([binding(), binding('actor:2')]);
	assert.equal(await resolveCanonicalActorBindingV1(db, request), null);
});

for (const field of ['principal_id', 'membership_id', 'tenant_id', 'company_id'] as const) {
	test(`denies incompatible ${field}`, async t => {
		const { db, seed } = fixture(t);
		seed([binding()]);
		assert.equal(await resolveCanonicalActorBindingV1(db, { ...request, [field]: 'other:1' }), null);
	});
}

for (const transition of ['REVOKED', 'SUPERSEDED'] as const) {
	test(`denies a ${transition.toLowerCase()} binding`, async t => {
		const { db, seed, sqlite } = fixture(t);
		const value = binding();
		seed([value]);
		sqlite.prepare('INSERT INTO oag_can_transitions VALUES (?,?,?,?,?,?,?,?)').run(
			'transition:1', 'ACTOR_BINDING', value.binding.oag_actor_binding_id, transition,
			transition === 'SUPERSEDED' ? 'binding:successor' : null, from, 'correlation:1', '[]',
		);
		assert.equal(await resolveCanonicalActorBindingV1(db, request), null);
	});
}

test('denies a future binding and a malformed evaluation instant', async t => {
	const { db, seed } = fixture(t);
	seed([binding('actor:1', '2026-11-27T11:00:00.000Z')]);
	assert.equal(await resolveCanonicalActorBindingV1(db, request), null);
	assert.equal(await resolveCanonicalActorBindingV1(db, { ...request, as_of: 'tomorrow' }), null);
});

test('denies evidence missing from the current graph or with a substituted digest', async t => {
	const missing = fixture(t);
	missing.seed([binding()], [reference(binding('actor:other'))]);
	assert.equal(await resolveCanonicalActorBindingV1(missing.db, request), null);
	const substituted = fixture(t);
	const value = binding();
	substituted.seed([value], [semanticReferenceV1('ACTOR_BINDING', value.binding.oag_actor_binding_id, {})]);
	assert.equal(await resolveCanonicalActorBindingV1(substituted.db, request), null);
});

test('denies when the graph is absent or is effective after as_of', async t => {
	const missing = fixture(t);
	missing.seed([binding()], []);
	assert.equal(await resolveCanonicalActorBindingV1(missing.db, request), null);
	const future = fixture(t);
	future.seed([binding()], undefined, '2026-11-27T11:00:00.000Z');
	assert.equal(await resolveCanonicalActorBindingV1(future.db, request), null);
});

test('denies an ambiguous graph and an OIR membership that is no longer active', async t => {
	const ambiguous = fixture(t);
	ambiguous.seed([binding()]);
	ambiguous.seed([], [reference(binding('actor:other'))]);
	assert.equal(await resolveCanonicalActorBindingV1(ambiguous.db, request), null);

	const revoked = fixture(t);
	revoked.seed([binding()]);
	revoked.sqlite.prepare(`UPDATE oir_organization_memberships
		SET lifecycle_state = 'REVOKED', lifecycle_decision_reference = 'decision:1', lifecycle_changed_at = ?
		WHERE membership_id = ?`).run(request.as_of, request.membership_id);
	assert.equal(await resolveCanonicalActorBindingV1(revoked.db, request), null);
});

test('provides the actor accepted by the proof store while proof resolution still requires independent authority', async t => {
	const { db, seed } = fixture(t);
	seed([binding()]);
	const resolved = await resolveCanonicalActorBindingV1(db, request);
	assert.ok(resolved);
	const proofRequest = {
		...request, version: 1, oag_actor_id: resolved.binding.oag_actor_id,
		requested_domain: 'test', correlation_id: 'correlation:1', causal_references: [],
		requested_scope: {
			domain: 'test', intents: ['INFORM'], scopes: ['READ'], limits: [],
			team_or_subordinate_actor_ids: [], operational_constraints: [],
		},
	} as const;
	const store = new D1EffectiveAuthorityProofStoreV1(db);
	assert.equal((await new CanonicalOrganizationalAuthorityD1V1(db).resolveCurrentState(request.tenant_id, request.company_id))
		?.references[0]?.identity, resolved.binding.oag_actor_binding_id);
	assert.deepEqual((await store.loadCurrentState(proofRequest))?.candidates, []);
	await assert.rejects(
		new EffectiveOperationalAuthorityProofRuntimeV1({
			loadCurrentState: q => store.loadCurrentState(q),
			find: q => store.find(q),
			persist: async () => assert.fail('proof persistence is outside binding verification'),
			audit: async () => {},
		}).resolveCurrentEffectiveOperationalAuthorityProofV1(proofRequest),
		{ message: 'OAG_AUTHORITY_PROOF_STALE' },
	);
});
