import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { identifier } from "../../contracts/identifiers.v1";
import { D1OperationalIdentityRepositories } from "../../persistence/operational-identity.d1";
import type { ResolvedOperationalParticipationV1 } from "../../participation/participation.contracts.v1";
import { D1UploadAuthorizationPersistence } from "../authorization.persistence.d1";
import { DeterministicUploadAuthorizationPolicyV1 } from "../authorization.policy.v1";
import { GovernedUploadAuthorizationRuntime } from "../authorization.runtime.v1";
import { createDocumentaryRequestBindingV1, type DocumentarySourceV1 } from "../documentary.authorization.contracts.v1";
import { DocumentaryAuthorizationRuntimeV1, sqliteOirDatabase } from "../documentary.authorization.runtime.v1";

const start = "2026-01-01T00:00:00.000Z";
const now = "2026-01-01T00:00:01.000Z";
const end = "2026-01-01T01:00:00.000Z";
const migrationName = "0036_oir_documentary_authority.sql";
const migrations = join(process.cwd(), "planneragent/core/migrations");
const scope = {
  principal_id: identifier("PrincipalId", "synthetic-principal"),
  session_id: identifier("SessionId", "synthetic-session"),
  membership_id: identifier("MembershipId", "synthetic-membership"),
  tenant_id: identifier("TenantId", "synthetic-tenant"),
  company_id: identifier("CompanyId", "synthetic-company"),
  participation_context_id: identifier("ParticipationContextId", "synthetic-participation"),
  correlation_id: identifier("CorrelationId", "synthetic-correlation"),
  membership_state_version: start,
  ownership_reference: "synthetic-ownership",
  company_selection_reference: "synthetic-selection",
  resource: "evidence:synthetic",
  purpose: "synthetic-qualification",
} as const;
const bytes = [Buffer.from("synthetic workbook bytes"), Buffer.from("synthetic statement")];
const payloads = bytes.map((value, index) => ({ source_id: `synthetic-source-${index}`, bytes: value }));
const sources: readonly DocumentarySourceV1[] = payloads.map((payload, index) => ({
  source_id: payload.source_id,
  byte_length: payload.bytes.length,
  sha256: createHash("sha256").update(payload.bytes).digest("hex"),
  ...(index === 0
    ? { kind: "XLSX" as const, provenance: "USER_SUPPLIED_DOCUMENT" as const }
    : { kind: "USER_STATEMENT" as const, provenance: "USER_REPORTED_UNVERIFIED" as const }),
}));

function migrate(db: DatabaseSync) {
  db.exec(readFileSync(join(migrations, migrationName), "utf8"));
}

function legacyFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "act001-synthetic-"));
  const file = join(directory, "qualification.sqlite");
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const usageBootstrap = join(process.cwd(), "planneragent/core/src/sandbox/llm/sql/001_llm_usage.sql");
  // The baseline sandbox bootstrap starts with a non-SQL file-path header.
  db.exec(readFileSync(usageBootstrap, "utf8").replace(/^\/\/[^\n]*\n/, ""));
  const historical = readdirSync(migrations).filter(name => /^00(?:[0-2][0-9]|3[0-5])_.*\.sql$/.test(name)).sort();
  assert.equal(historical.length, 35);
  for (const migration of historical) db.exec(readFileSync(join(migrations, migration), "utf8"));
  db.exec(`
    INSERT INTO oir_principals VALUES ('synthetic-principal', 'HUMAN', 'ACTIVE', '${start}');
    INSERT INTO oir_external_authentication_bindings (
      external_authentication_identity_id, principal_id, actor_kind, provider, issuer,
      external_subject, authentication_method, assurance, verified_at, verification_reference
    ) VALUES ('synthetic-external', 'synthetic-principal', 'HUMAN', 'synthetic-provider',
      'synthetic-issuer', 'synthetic-subject', 'synthetic-method', 'MULTI_FACTOR', '${start}', 'synthetic-proof');
    INSERT INTO oir_server_sessions (session_id, principal_id, external_authentication_identity_id,
      issued_at, expires_at, assurance, lifecycle_state) VALUES ('synthetic-session',
      'synthetic-principal', 'synthetic-external', '${start}', '${end}', 'MULTI_FACTOR', 'ACTIVE');
    INSERT INTO oir_tenants VALUES ('synthetic-tenant', 'ACTIVE', '${start}');
    INSERT INTO oir_companies VALUES ('synthetic-company', 'ACTIVE', '${start}');
    INSERT INTO oir_tenant_company_ownership VALUES (
      'synthetic-company', 'synthetic-tenant', '${start}', NULL, 'synthetic-ownership');
    INSERT INTO oir_organization_memberships (membership_id, principal_id, company_id, lifecycle_state,
      created_at, invitation_or_request_reference) VALUES (
      'synthetic-membership', 'synthetic-principal', 'synthetic-company', 'REQUESTED', '${start}', 'synthetic-request');
    UPDATE oir_organization_memberships SET lifecycle_state = 'ACTIVE', activation_reference = 'synthetic-active',
      activated_at = '${start}' WHERE membership_id = 'synthetic-membership';
    INSERT INTO oir_company_selections (company_selection_id, session_id, principal_id, membership_id,
      company_id, selected_at, selection_reference) VALUES ('synthetic-selection-id', 'synthetic-session',
      'synthetic-principal', 'synthetic-membership', 'synthetic-company', '${start}', 'synthetic-selection');
    INSERT INTO oir_platform_roles VALUES ('synthetic-role', 'synthetic-role');
    INSERT INTO oir_membership_role_assignments VALUES (
      'synthetic-membership', 'synthetic-role', '${start}', 'synthetic-role-assignment', NULL, NULL);
    INSERT INTO oir_platform_permissions VALUES ('synthetic-upload-permission', 'UPLOAD_DATA', 'synthetic upload');
    INSERT INTO oir_role_permission_assignments VALUES (
      'synthetic-role', 'synthetic-upload-permission', '${start}', 'synthetic-upload-assignment');
  `);
  return { db, file };
}

function fixture(t: TestContext, grant = true) {
  const { db, file } = legacyFixture(t);
  migrate(db);
  let clock = now;
  const runtime = new DocumentaryAuthorizationRuntimeV1(file, () => clock);
  db.exec(`
    INSERT INTO oir_documentary_policies VALUES (
      'synthetic-tenant', 'synthetic-company', 'evidence:synthetic', 'synthetic-qualification',
      'synthetic-policy-v1', 60000, 1, 1);
  `);
  if (grant) db.exec(`
    INSERT INTO oir_platform_permissions VALUES (
      'synthetic-documentary-permission', 'INTRODUCE_DOCUMENTARY_EVIDENCE', 'synthetic documentary');
    INSERT INTO oir_role_permission_assignments VALUES (
      'synthetic-role', 'synthetic-documentary-permission', '${start}', 'synthetic-documentary-assignment');
  `);
  return { db, file, runtime, setClock: (value: string) => { clock = value; } };
}

async function setup(t: TestContext) {
  const value = fixture(t);
  const binding = await value.runtime.register(scope, "synthetic-logical-operation", sources);
  const decision = await value.runtime.issue(scope, binding);
  return { ...value, binding, decision };
}

function consumption(db: DatabaseSync, id: string) {
  return db.prepare("SELECT lifecycle_state FROM oir_authorization_consumptions WHERE authorization_decision_id = ?")
    .get(id)?.lifecycle_state;
}

function count(db: DatabaseSync, table: "oir_documentary_claims" | "oir_authorization_decisions") {
  return db.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total;
}

test("all historical migrations precede 0036 and the registry has no default documentary grants", t => {
  const { db } = legacyFixture(t);
  migrate(db);
  assert.deepEqual(db.prepare("SELECT code FROM oir_platform_permissions ORDER BY code").all().map(row => row.code), ["UPLOAD_DATA"]);
  assert.equal(db.prepare("SELECT count(*) AS total FROM oir_role_permission_assignments").get()?.total, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
});

test("UPLOAD_DATA alone does not grant documentary authority", async t => {
  const { runtime, db } = fixture(t, false);
  await assert.rejects(runtime.register(scope, "synthetic-ungranted", sources), /DOCUMENTARY_PERMISSION_MISSING/);
  assert.equal(count(db, "oir_authorization_decisions"), 0);
});

test("a policy that covers only one source denies the entire canonical manifest", async t => {
  const { runtime, db } = fixture(t);
  db.exec("UPDATE oir_documentary_policies SET allow_user_statement = 0");
  await assert.rejects(runtime.register(scope, "synthetic-partial", sources), /DOCUMENTARY_POLICY_DENIED/);
  assert.equal(count(db, "oir_authorization_decisions"), 0);
});

for (const field of ["principal_id", "session_id", "membership_id", "tenant_id", "company_id",
  "resource", "purpose", "membership_state_version", "ownership_reference", "company_selection_reference"] as const) {
  test(`rejects invalid current ${field}`, async t => {
    const { runtime } = fixture(t);
    await assert.rejects(runtime.register({ ...scope, [field]: "synthetic-incorrect" }, "synthetic-invalid", sources),
      /DOCUMENTARY_(?:SCOPE_INVALID|POLICY_DENIED)/);
  });
}

test("request identity survives a new runtime and reversed manifest order, with no changed-content retry", async t => {
  const { db, file, runtime, binding } = await setup(t);
  const restarted = new DocumentaryAuthorizationRuntimeV1(file, () => now);
  const retried = await restarted.register(scope, "synthetic-logical-operation", [...sources].reverse());
  assert.deepEqual(retried, binding);
  await assert.rejects(restarted.register(scope, "synthetic-logical-operation", [sources[0]!]), /DOCUMENTARY_BINDING_MISMATCH/);
  await assert.rejects(runtime.register({ ...scope, correlation_id: identifier("CorrelationId", "synthetic-other") },
    "synthetic-logical-operation", sources), /DOCUMENTARY_BINDING_MISMATCH/);
  assert.equal(db.prepare("SELECT count(*) AS total FROM oir_documentary_requests").get()?.total, 1);
});

test("manifest digest, substituted source identity, substituted request, and correlation cannot be rebound", async t => {
  const { runtime, binding, decision, db } = await setup(t);
  const substitute = await runtime.register(scope, "synthetic-other-operation", sources);
  for (const tampered of [
    { ...binding, manifest_digest: "0".repeat(64) },
    createDocumentaryRequestBindingV1(binding.context, [{ ...sources[0]!, source_id: "synthetic-foreign" }, sources[1]!]),
    createDocumentaryRequestBindingV1({ ...binding.context, correlation_id: identifier("CorrelationId", "synthetic-forged") }, sources),
    substitute,
  ]) {
    // Give the substituted manifest matching IDs and bytes to exercise durable binding validation.
    const tamperedPayloads = tampered.sources.map(source => ({
      source_id: source.source_id,
      bytes: source.kind === "XLSX" ? bytes[0]! : bytes[1]!,
    }));
    await assert.rejects(runtime.consume(scope, decision, tampered, tamperedPayloads), /DOCUMENTARY_BINDING_MISMATCH/);
  }
  assert.equal(consumption(db, decision), "ISSUED");
  assert.equal(count(db, "oir_documentary_claims"), 0);
});

test("both payload digests, source IDs, and complete byte inventory are verified before claim", async t => {
  const { runtime, binding, decision, db } = await setup(t);
  for (const tampered of [
    [{ ...payloads[0]!, bytes: Buffer.from("synthetic wrong workbook") }, payloads[1]!],
    [payloads[0]!, { ...payloads[1]!, bytes: Buffer.from("synthetic wrong statement") }],
    [payloads[0]!, { ...payloads[1]!, source_id: "synthetic-substitute" }],
    [payloads[0]!],
  ]) {
    await assert.rejects(runtime.consume(scope, decision, binding, tampered), /DOCUMENTARY_PAYLOAD_INVALID/);
  }
  assert.equal(consumption(db, decision), "ISSUED");
  assert.equal(count(db, "oir_documentary_claims"), 0);
});

test("trusted consumption scope cannot be substituted", async t => {
  const { runtime, binding, decision } = await setup(t);
  await assert.rejects(runtime.consume({ ...scope, session_id: identifier("SessionId", "synthetic-other-session") },
    decision, binding, payloads), /DOCUMENTARY_BINDING_MISMATCH/);
});

test("exact expiry boundary rejects the issued decision", async t => {
  const { runtime, binding, decision, setClock } = await setup(t);
  setClock(binding.context.expires_at);
  await assert.rejects(runtime.consume(scope, decision, binding, payloads), /DOCUMENTARY_EXPIRED/);
});

for (const [label, change, expected] of [
  ["role", `UPDATE oir_membership_role_assignments SET revoked_at = '${now}', revocation_reference = 'synthetic-revocation'`, /DOCUMENTARY_PERMISSION_MISSING/],
  ["permission", "DELETE FROM oir_role_permission_assignments WHERE assignment_reference = 'synthetic-documentary-assignment'", /DOCUMENTARY_PERMISSION_MISSING/],
  ["session", "UPDATE oir_server_sessions SET lifecycle_state = 'REVOKED', revocation_reference = 'synthetic-revocation'", /DOCUMENTARY_SCOPE_INVALID/],
  ["membership", `UPDATE oir_organization_memberships SET lifecycle_state = 'SUSPENDED', lifecycle_decision_reference = 'synthetic-suspension', lifecycle_changed_at = '${now}'`, /DOCUMENTARY_SCOPE_INVALID/],
  ["policy version", "UPDATE oir_documentary_policies SET policy_version = 'synthetic-v2'", /DOCUMENTARY_POLICY_CHANGED/],
  ["policy coverage", "UPDATE oir_documentary_policies SET allow_user_statement = 0", /DOCUMENTARY_POLICY_DENIED/],
  ["same-version policy", "UPDATE oir_documentary_policies SET validity_ms = 55000", /DOCUMENTARY_POLICY_CHANGED/],
] as const) {
  test(`consumption revalidates current ${label}`, async t => {
    const { runtime, binding, decision, db } = await setup(t);
    db.exec(change);
    await assert.rejects(runtime.consume(scope, decision, binding, payloads), expected);
    assert.equal(consumption(db, decision), "ISSUED");
    assert.equal(count(db, "oir_documentary_claims"), 0);
  });
}

test("claim, canonical consumption, and correlated audit commit together and same-decision replay fails", async t => {
  const { runtime, binding, decision, db } = await setup(t);
  assert.equal(await runtime.consume(scope, decision, binding, payloads), undefined);
  const claim = db.prepare("SELECT * FROM oir_documentary_claims").get();
  assert.equal(claim?.request_id, binding.context.request_id);
  assert.equal(claim?.decision_id, decision);
  assert.equal(claim?.claimed_at, now);
  assert.equal(consumption(db, decision), "CONSUMED");
  const audit = db.prepare("SELECT * FROM oir_identity_audit_events WHERE executing_component = ?")
    .get("oir.documentary.authorization.consume.v1");
  assert.equal(audit?.authorization_decision_id, decision);
  assert.equal(audit?.correlation_id, scope.correlation_id);
  assert.equal(audit?.principal_id, scope.principal_id);
  assert.deepEqual(JSON.parse(String(audit?.caused_by_json)), [binding.context.request_id, binding.binding_digest]);
  await assert.rejects(runtime.consume(scope, decision, binding, payloads), /DOCUMENTARY_REPLAY/);
  assert.equal(count(db, "oir_documentary_claims"), 1);
  t.diagnostic("Observed one committed claim, one CONSUMED transition, and one matching consumption audit.");
});

test("separately issued decisions cannot consume one durable logical request twice", async t => {
  const { runtime, binding, decision, db } = await setup(t);
  const other = await runtime.issue(scope, binding);
  assert.notEqual(other, decision);
  await runtime.consume(scope, decision, binding, payloads);
  await assert.rejects(runtime.consume(scope, other, binding, payloads), /DOCUMENTARY_REPLAY/);
  assert.equal(consumption(db, other), "ISSUED");
  assert.equal(count(db, "oir_documentary_claims"), 1);
});

test("a forced audit insert failure rolls back claim and consumption and permits a legitimate retry", async t => {
  const { runtime, binding, decision, db } = await setup(t);
  db.exec(`CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON oir_identity_audit_events
    WHEN NEW.executing_component = 'oir.documentary.authorization.consume.v1'
    BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_AUDIT_FAILURE'); END;`);
  await assert.rejects(runtime.consume(scope, decision, binding, payloads), /SYNTHETIC_AUDIT_FAILURE/);
  assert.equal(consumption(db, decision), "ISSUED");
  assert.equal(count(db, "oir_documentary_claims"), 0);
  assert.equal(db.prepare("SELECT count(*) AS total FROM oir_identity_audit_events").get()?.total, 1);
  db.exec("DROP TRIGGER synthetic_audit_failure");
  await runtime.consume(scope, decision, binding, payloads);
  assert.equal(consumption(db, decision), "CONSUMED");
  assert.equal(count(db, "oir_documentary_claims"), 1);
  t.diagnostic("Audit trigger aborted the write. The claim and consumption transition rolled back before retry.");
});

test("a failed conditional consumption rolls back the claim before a legitimate retry", async t => {
  const { runtime, binding, decision, db } = await setup(t);
  db.exec(`CREATE TRIGGER synthetic_consumption_failure BEFORE UPDATE ON oir_authorization_consumptions
    BEGIN SELECT RAISE(IGNORE); END;`);
  await assert.rejects(runtime.consume(scope, decision, binding, payloads), /DOCUMENTARY_REPLAY/);
  assert.equal(consumption(db, decision), "ISSUED");
  assert.equal(count(db, "oir_documentary_claims"), 0);
  assert.equal(db.prepare("SELECT count(*) AS total FROM oir_identity_audit_events").get()?.total, 1);
  db.exec("DROP TRIGGER synthetic_consumption_failure");
  await runtime.consume(scope, decision, binding, payloads);
  assert.equal(consumption(db, decision), "CONSUMED");
  assert.equal(count(db, "oir_documentary_claims"), 1);
});

test("overlapping SQLite connections contend for the write lock and only one can claim", { timeout: 15000 }, async t => {
  const { runtime, binding, decision, db, file } = await setup(t);
  const other = await runtime.issue(scope, binding);
  const control = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const { readFileSync } = require("node:fs");
    const assert = require("node:assert/strict");
    assert.match(readFileSync("/proc/thread-self/status", "utf8"), /^Seccomp:\\s+2$/m);
    const { DocumentaryAuthorizationRuntimeV1 } = require(workerData.module);
    const control = new Int32Array(workerData.control);
    const runtime = new DocumentaryAuthorizationRuntimeV1(workerData.file, () => {
      parentPort.postMessage("writer-holds-lock");
      if (Atomics.wait(control, 0, 0, 7000) === "timed-out") throw Error("worker lock probe timed out");
      return workerData.now;
    });
    runtime.consume(workerData.scope, workerData.decision, workerData.binding, workerData.payloads)
      .then(() => parentPort.postMessage("writer-committed"), error => { throw error; });
  `, { eval: true, workerData: { module: require.resolve("../documentary.authorization.runtime.v1"),
    control: control.buffer, file, now, scope, decision, binding, payloads } });
  t.after(() => worker.terminate().then(() => undefined));
  const reached = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<void>();
  completed.promise.catch(() => undefined);
  worker.on("message", message => {
    if (message === "writer-holds-lock") reached.resolve();
    if (message === "writer-committed") completed.resolve();
  });
  worker.on("error", error => { reached.reject(error); completed.reject(error); });
  await reached.promise;
  try {
    await assert.rejects(runtime.consume(scope, other, binding, payloads),
      (error: unknown) => error instanceof Error && /database is locked/.test(error.message));
    assert.equal(count(db, "oir_documentary_claims"), 0);
    assert.equal(consumption(db, decision), "ISSUED");
  } finally {
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0);
  }
  await completed.promise;
  await assert.rejects(runtime.consume(scope, other, binding, payloads), /DOCUMENTARY_REPLAY/);
  assert.equal(count(db, "oir_documentary_claims"), 1);
  assert.equal(consumption(db, decision), "CONSUMED");
  assert.equal(consumption(db, other), "ISSUED");
  t.diagnostic("A second writer received SQLITE_BUSY while the first held the write lock. Its retry was denied as replay.");
});

function uploadRuntime(db: DatabaseSync) {
  const d1 = sqliteOirDatabase(db);
  let sequence = 0;
  return new GovernedUploadAuthorizationRuntime({
    authorizations: new D1OperationalIdentityRepositories(d1).authorizations,
    persistence: new D1UploadAuthorizationPersistence(d1),
    policy: new DeterministicUploadAuthorizationPolicyV1({
      version: "synthetic-upload-policy", allowed_resource_prefixes: ["upload:"],
      allowed_purposes: ["synthetic-upload"], validity_ms: 60000,
    }),
    ids: {
      authorizationDecisionId: () => identifier("AuthorizationDecisionId", `synthetic-upload-decision-${++sequence}`),
      authorizationAuditEventId: () => `synthetic-upload-audit-${++sequence}`,
      replayStateReference: id => identifier("ReplayStateReference", `synthetic-upload-replay:${id}`),
    },
    now: () => now,
  }, { executing_component: "synthetic-legacy-upload" });
}

test("0036 preserves populated permission, authorization, consumption, and audit history and actual legacy upload", async t => {
  const { db } = legacyFixture(t);
  const legacy = uploadRuntime(db);
  const participation: ResolvedOperationalParticipationV1 = {
    version: 1, participation_context_id: scope.participation_context_id, session_id: scope.session_id,
    principal_id: scope.principal_id, membership_id: scope.membership_id, owning_tenant_id: scope.tenant_id,
    selected_company_id: scope.company_id, audit_lineage: [], baseline_permissions: ["UPLOAD_DATA"],
    platform_role_ids: [identifier("PlatformRoleId", "synthetic-role")],
    platform_permission_ids: [identifier("PlatformPermissionId", "synthetic-upload-permission")],
    membership_state_version: start, ownership_reference: scope.ownership_reference,
    company_selection_reference: scope.company_selection_reference, resolved_at: now, correlation_id: scope.correlation_id,
  };

  async function issue(number: number) {
    const upload_id = identifier("UploadId", `synthetic-upload-${number}`);
    const result = await legacy.authorize({ version: 1, participation, upload_id, resource: "upload:synthetic",
      purpose: "synthetic-upload", correlation_id: scope.correlation_id, causal_references: [] });
    assert.ok(result.governed_context);
    const context = result.governed_context;
    return () => legacy.consume(context, { ...context, correlation_id: scope.correlation_id });
  }
  const consumeOld = await issue(1);
  const consumePending = await issue(2);
  await consumeOld();
  const audit = new D1OperationalIdentityRepositories(sqliteOirDatabase(db)).audit;
  await audit.append({
    version: 1,
    audit_event_id: identifier("AuditEventId", "synthetic-legacy-identity-audit"),
    authenticated_actor: {
      actor_kind: "HUMAN",
      external_authentication_identity_id: identifier("ExternalAuthenticationIdentityId", "synthetic-external"),
    },
    executing_component: "synthetic-legacy-audit",
    principal_id: scope.principal_id,
    session_id: scope.session_id,
    participation_context_id: scope.participation_context_id,
    authorization_decision_id: identifier("AuthorizationDecisionId", "synthetic-upload-decision-1"),
    correlation_id: scope.correlation_id,
    caused_by: [],
    recorded_at: now,
  });
  const tables = ["oir_platform_permissions", "oir_role_permission_assignments", "oir_authorization_decisions",
    "oir_authorization_consumptions", "oir_governed_upload_authorizations", "oir_authorization_audit_events",
    "oir_identity_audit_events", "oir_governed_upload_admissions"];
  const snapshot = () => tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const old = snapshot();
  const oldKeys = tables.map(table => db.prepare(`PRAGMA foreign_key_list(${table})`).all());
  migrate(db);
  assert.deepEqual(snapshot(), old);
  assert.deepEqual(tables.map(table => db.prepare(`PRAGMA foreign_key_list(${table})`).all()), oldKeys);
  await assert.rejects(consumeOld(), /AUTHORIZATION_ALREADY_CONSUMED/);
  await consumePending();
  await (await issue(3))();
  assert.equal(db.prepare("SELECT count(*) AS total FROM oir_authorization_consumptions WHERE lifecycle_state = 'CONSUMED'").get()?.total, 3);
  assert.throws(() => db.exec("UPDATE oir_authorization_decisions SET resource = 'synthetic-modified'"), /IMMUTABLE/);
  assert.throws(() => db.exec("DELETE FROM oir_authorization_consumptions"), /IMMUTABLE/);
  assert.throws(() => db.exec("DELETE FROM oir_authorization_audit_events"), /IMMUTABLE/);
  assert.throws(() => db.exec("DELETE FROM oir_platform_permissions WHERE code = 'UPLOAD_DATA'"), /FOREIGN KEY/);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  t.diagnostic(`Preserved legacy rows: ${tables.map((table, index) => `${table}=${old[index]!.length}`).join(", ")}`);
  t.diagnostic("Foreign keys preserved. foreign_key_check returned zero rows and integrity_check returned ok.");
});

test("0036 rolls back when the pre-commit foreign-key guard detects legacy corruption", t => {
  const { db, file } = legacyFixture(t);
  db.exec(`PRAGMA foreign_keys = OFF;
    INSERT INTO oir_role_permission_assignments VALUES (
      'synthetic-role', 'synthetic-orphan', '${start}', 'synthetic-orphan-assignment');
    PRAGMA foreign_keys = ON;`);
  const originalSchema = db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all();
  const migrating = new DatabaseSync(file);
  try {
    assert.throws(() => migrate(migrating), /CHECK constraint failed/);
    assert.equal(migrating.isTransaction, false);
  } finally {
    migrating.close();
  }
  assert.deepEqual(db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all(), originalSchema);
  assert.equal(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
  db.exec("DELETE FROM oir_role_permission_assignments WHERE assignment_reference = 'synthetic-orphan-assignment'");
  migrate(db);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("new request and decision bindings and claims cannot be updated or removed", async t => {
  const { db, runtime, binding, decision } = await setup(t);
  await runtime.consume(scope, decision, binding, payloads);
  for (const [table, column] of [
    ["oir_documentary_requests", "request_id"], ["oir_documentary_decision_bindings", "decision_id"],
    ["oir_documentary_claims", "request_id"],
  ]) {
    assert.throws(() => db.exec(`UPDATE ${table} SET ${column} = ${column}`), /IMMUTABLE/);
    assert.throws(() => db.exec(`DELETE FROM ${table}`), /IMMUTABLE/);
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
});
