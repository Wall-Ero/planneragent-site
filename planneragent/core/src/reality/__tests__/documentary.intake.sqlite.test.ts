import { strToU8, zipSync } from "fflate";
import { spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { test, type TestContext } from "node:test";
import { identifier } from "../../operational-identity/contracts/identifiers.v1";
import { DocumentaryIntakeRuntimeV1 } from "../documentary.intake.runtime.v1";

const start = "2026-01-01T00:00:00.000Z";
const now = "2026-01-01T00:00:01.000Z";
const end = "2026-01-01T01:00:00.000Z";
const migrations = join(process.cwd(), "planneragent/core/migrations");
function fixture(t: TestContext) {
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

const session = identifier("SessionId", "synthetic-session");
const company = identifier("CompanyId", "synthetic-company");
const workbook = zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
  "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
  "xl/workbook.xml": strToU8('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Synthetic" sheetId="1" r:id="rId1"/></sheets></workbook>'),
  "xl/_rels/workbook.xml.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
  "xl/worksheets/sheet1.xml": strToU8('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>'),
}, { mtime: new Date("2026-01-01T00:00:00.000Z") });
const statement = Buffer.from("synthetic statement");

function setup(t: TestContext) {
  const { db, file } = fixture(t);
  db.exec(readFileSync(join(migrations, "0036_oir_documentary_authority.sql"), "utf8"));
  db.exec(readFileSync("planneragent/core/src/reality/documentary.intake.schema.sqlite.v1.sql", "utf8"));
  db.exec(`
    INSERT INTO oir_documentary_policies VALUES (
      'synthetic-tenant', 'synthetic-company', 'evidence:synthetic', 'synthetic-qualification',
      'synthetic-policy-v1', 60000, 1, 1);
    INSERT INTO oir_platform_permissions VALUES ('synthetic-documentary-permission', 'INTRODUCE_DOCUMENTARY_EVIDENCE', 'synthetic documentary');
    INSERT INTO oir_role_permission_assignments VALUES (
      'synthetic-role', 'synthetic-documentary-permission', '${start}', 'synthetic-documentary-assignment');
  `);
  let at = now;
  let afterRead: (() => void) | undefined;
  const make = () => new DocumentaryIntakeRuntimeV1(file, { resource: "evidence:synthetic",
    purpose: "synthetic-qualification", domain: "synthetic", now: () => { const sampled = at; afterRead?.(); return sampled; } });
  return { db, file, make, setTime: (value: string) => { at = value; }, onClock: (hook?: () => void) => { afterRead = hook; } };
}

test("admits both originals after restart and returns only opaque status", async t => {
  const { db, make } = setup(t);
  const started = await freshStage(make(), session, company, workbook, statement);
  const result = await make().resume(session, started.operation);
  assert.deepEqual(result, { operation: started.operation, status: "ADMITTED" });
  assert.deepEqual(await make().resume(session, started.operation), result);
  const receipt = db.prepare("SELECT * FROM documentary_intake_receipts").get();
  assert.ok(receipt?.retention_id);
  const artifact = JSON.parse(String(receipt.retention_json));
  assert.equal(artifact.composition, null);
  assert.equal(artifact.entries.length, 2);
  const staged = db.prepare("SELECT workbook, statement FROM documentary_intake_operations").get();
  assert.deepEqual(staged?.workbook, Uint8Array.from(workbook));
  assert.deepEqual(staged?.statement, Uint8Array.from(statement));
  const evidenceDirectory = process.env.ACT001_INTAKE_FIXTURE_EVIDENCE_DIRECTORY;
  if (evidenceDirectory) {
    writeFileSync(join(evidenceDirectory, "synthetic.xlsx"), workbook);
    writeFileSync(join(evidenceDirectory, "synthetic-statement.txt"), statement);
    const lineage = {
      operation: db.prepare(`SELECT operation_id, acquired_at, domain, scope_json, manifest_json,
        length(workbook) AS workbook_length, length(statement) AS statement_length FROM documentary_intake_operations`).get(),
      request: db.prepare("SELECT * FROM oir_documentary_requests").get(),
      decision: db.prepare("SELECT * FROM oir_authorization_decisions").get(),
      decisionBinding: db.prepare("SELECT * FROM oir_documentary_decision_bindings").get(),
      claim: db.prepare("SELECT * FROM oir_documentary_claims").get(),
      consumption: db.prepare("SELECT * FROM oir_authorization_consumptions").get(),
      audit: db.prepare("SELECT * FROM oir_identity_audit_events ORDER BY executing_component").all(),
      receipt,
    };
    writeFileSync(join(evidenceDirectory, "synthetic-lineage.json"), JSON.stringify(lineage, null, 2));
  }
  assert.ok(artifact.entries.some((entry: { introduction: { provenance_refs: string[] } }) =>
    entry.introduction.provenance_refs.includes("USER_REPORTED_UNVERIFIED")));
});

function counts(db: DatabaseSync) {
  return ["oir_documentary_decision_bindings", "oir_documentary_claims", "documentary_intake_receipts"]
    .map(table => db.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total);
}

async function stopAfterClaim(db: DatabaseSync, run: () => Promise<unknown>) {
  db.exec(`CREATE TRIGGER synthetic_interrupt_receipt BEFORE INSERT ON documentary_intake_receipts
    BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_INTERRUPTION'); END;`);
  await assert.rejects(run, /SYNTHETIC_INTERRUPTION/);
  assert.deepEqual(counts(db), [1, 1, 0]);
  db.exec("DROP TRIGGER synthetic_interrupt_receipt");
}

const removePermission = `DELETE FROM oir_role_permission_assignments
  WHERE platform_permission_id = 'synthetic-documentary-permission'`;
const restorePermission = `INSERT INTO oir_role_permission_assignments VALUES (
  'synthetic-role', 'synthetic-documentary-permission', '${start}', 'synthetic-documentary-assignment')`;

test("rejects forged sessions, wrong companies, missing sources and unqualified resume", async t => {
  const { db, make } = setup(t);
  const forged = identifier("SessionId", "forged");
  await assert.rejects(freshStage(make(), forged, company, workbook, statement), /SESSION_INVALID/);
  await assert.rejects(freshStage(make(), session, identifier("CompanyId", "other"), workbook, statement), /SCOPE_INVALID/);
  await assert.rejects(freshStage(make(), session, company, workbook, Buffer.alloc(0)), /INTAKE_INVALID/);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await assert.rejects(make().resume(forged, operation), /INTAKE_UNAVAILABLE/);
  assert.equal((await make().resume(session, operation)).status, "ADMITTED");
  await assert.rejects(make().resume(forged, operation), /INTAKE_UNAVAILABLE/);
  assert.deepEqual(Object.getOwnPropertyNames(Object.getPrototypeOf(make())).filter(name => /retriev|disclos|deliver/i.test(name)), []);
  assert.throws(() => db.exec("UPDATE documentary_intake_receipts SET retention_json = '{}'"), /IMMUTABLE/);
  assert.throws(() => db.exec("INSERT OR REPLACE INTO documentary_intake_receipts SELECT * FROM documentary_intake_receipts"), /RECEIPT_INVALID/);
});

test("rejects inactive identity and ambiguous tenant ownership", async t => {
  const { db, make } = setup(t);
  db.exec(`DROP INDEX oir_one_current_tenant_per_company;
    INSERT INTO oir_tenants VALUES ('ambiguous', 'ACTIVE', '${start}');
    INSERT INTO oir_tenant_company_ownership VALUES ('synthetic-company', 'ambiguous', '${now}', NULL, 'other-owner');`);
  await assert.rejects(freshStage(make(), session, company, workbook, statement), /TENANT_OWNERSHIP_AMBIGUOUS/);
  db.exec(`UPDATE oir_server_sessions SET lifecycle_state = 'REVOKED',
    revocation_reference = 'test-revocation' WHERE session_id = 'synthetic-session'`);
  await assert.rejects(freshStage(make(), session, company, workbook, statement), /SESSION_INVALID/);
  assert.deepEqual(counts(db), [0, 0, 0]);
});

test("fails closed on a changed server-side selection", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  db.exec(`UPDATE oir_company_selections SET invalidated_at = '${now}', invalidation_reason = 'RESELECTED';
    INSERT INTO oir_company_selections (company_selection_id, session_id, principal_id,
    membership_id, company_id, selected_at, selection_reference) VALUES (
    'replacement', 'synthetic-session', 'synthetic-principal', 'synthetic-membership', 'synthetic-company',
    '${now}', 'replacement-selection');`);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [0, 0, 0]);
});

test("upload permission cannot substitute for documentary permission", async t => {
  const { db, make } = setup(t);
  db.exec(removePermission);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [0, 0, 0]);
});

test("a policy that covers only the workbook excludes the complete manifest", async t => {
  const { db, make } = setup(t);
  db.exec("UPDATE oir_documentary_policies SET allow_user_statement = 0");
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [0, 0, 0]);
});

test("recovers a committed issue after interruption, without another issue", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  db.exec(`CREATE TRIGGER synthetic_interrupt_consume BEFORE INSERT ON oir_documentary_claims
    BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_INTERRUPTION'); END;`);
  await assert.rejects(make().resume(session, operation), /SYNTHETIC_INTERRUPTION/);
  assert.deepEqual(counts(db), [1, 0, 0]);
  db.exec("DROP TRIGGER synthetic_interrupt_consume");
  assert.equal((await make().resume(session, operation)).status, "ADMITTED");
  assert.deepEqual(counts(db), [1, 1, 1]);
});

test("refuses consumption of a recovered decision after role revocation", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  db.exec(`CREATE TRIGGER synthetic_interrupt_consume BEFORE INSERT ON oir_documentary_claims
    BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_INTERRUPTION'); END;`);
  await assert.rejects(make().resume(session, operation), /SYNTHETIC_INTERRUPTION/);
  db.exec("DROP TRIGGER synthetic_interrupt_consume");
  db.exec(removePermission);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [1, 0, 0]);
});

test("rolls back failed finalization, recovers the claim, and converges after duplicate resumes", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  const results = await Promise.all(Array.from({ length: 5 }, () => make().resume(session, operation)));
  assert.deepEqual(results, Array.from({ length: 5 }, () => ({ operation, status: "ADMITTED" })));
  assert.deepEqual(counts(db), [1, 1, 1]);
  const receipt = db.prepare(`SELECT r.decision_id, r.request_id, c.claimed_at, r.admitted_at, r.admission_id, r.retention_id
    FROM documentary_intake_receipts r JOIN oir_documentary_claims c USING (request_id, decision_id)`).get();
  assert.ok(receipt?.retention_id);
  t.diagnostic(JSON.stringify(receipt));
});

test("concurrent duplicate submissions before issue yield one claim and one receipt", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  const results = await Promise.all(Array.from({ length: 5 }, () => make().resume(session, operation)));
  assert.ok(results.every(result => result.status === "ADMITTED"));
  assert.deepEqual(counts(db).slice(1), [1, 1]);
});

test("revocation after consumption preserves the claim and permanently holds the operation", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  db.exec(removePermission);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  db.exec(restorePermission);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [1, 1, 0]);
  assert.equal(db.prepare("SELECT reason FROM documentary_intake_holds").get()?.reason, "DOCUMENTARY_PERMISSION_MISSING");
});

test("expiry at the receipt write boundary holds the consumed request", async t => {
  const { db, make, setTime, onClock } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  const expiry = String(db.prepare("SELECT expires_at FROM oir_authorization_decisions").get()?.expires_at);
  let samples = 0;
  onClock(() => { if (++samples === 2) setTime(expiry); });
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [1, 1, 0]);
  assert.equal(db.prepare("SELECT reason FROM documentary_intake_holds").get()?.reason, "DOCUMENTARY_EXPIRED");
});

test("same-length tampering after consumption is durably held", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  assert.throws(() => db.prepare("UPDATE documentary_intake_operations SET workbook = ?").run(Buffer.alloc(workbook.length)), /IMMUTABLE/);
  db.exec("DROP TRIGGER documentary_intake_operations_update");
  db.prepare("UPDATE documentary_intake_operations SET workbook = ?").run(Buffer.alloc(workbook.length));
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [1, 1, 0]);
});

for (const mutation of [
  "json_remove(manifest_json, '$[1]')",
  "json_insert(manifest_json, '$[2]', json_extract(manifest_json, '$[1]'))",
  "json_set(manifest_json, '$[1].provenance', 'USER_SUPPLIED_DOCUMENT')",
]) {
  test(`rejects altered staged coverage: ${mutation}`, async t => {
    const { db, make } = setup(t);
    const { operation } = await freshStage(make(), session, company, workbook, statement);
    db.exec("DROP TRIGGER documentary_intake_operations_update");
    db.exec(`UPDATE documentary_intake_operations SET manifest_json = ${mutation}`);
    assert.equal((await make().resume(session, operation)).status, "HELD");
    assert.deepEqual(counts(db), [0, 0, 0]);
  });
}

test("a concurrent writer holding revocation wins before receipt finalization", async t => {
  const { db, file, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const { DatabaseSync } = require("node:sqlite");
    const guard = globalThis[Symbol.for("planneragent.oneshot.offline.network-denial.v1")];
    guard.assertNoUnexpectedAttempts();
    const db = new DatabaseSync(workerData.file);
    db.exec("BEGIN IMMEDIATE");
    db.exec(workerData.removePermission);
    parentPort.postMessage("locked");
    parentPort.once("message", () => { db.exec("COMMIT"); db.close(); parentPort.postMessage("committed"); });
  `, { eval: true, workerData: { file, removePermission } });
  t.after(() => worker.terminate().then(() => undefined));
  await new Promise<void>((resolve, reject) => {
    worker.once("error", reject);
    worker.once("message", message => message === "locked" ? resolve() : reject(new Error(String(message))));
  });
  const result = make().resume(session, operation);
  setTimeout(() => worker.postMessage("release"), 15);
  assert.equal((await result).status, "HELD");
  assert.deepEqual(counts(db), [1, 1, 0]);
});

test("holds a claim whose canonical consumption lineage was altered", async t => {
  const { db, make } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  db.exec(`DROP TRIGGER oir_authorization_consumption_guard;
    UPDATE oir_authorization_consumptions SET consumption_reference = 'invalid-lineage'`);
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [1, 1, 0]);
  assert.equal(db.prepare("SELECT reason FROM documentary_intake_holds").get()?.reason, "DOCUMENTARY_BINDING_MISMATCH");
});

for (const [checkpoint, expected] of [
  ["stage", [0, 0, 0]],
  ["issue", [1, 0, 0]],
  ["consume", [1, 1, 0]],
  ["receipt", [1, 1, 1]],
] as const) {
  test(`recovers after a Node process exits at the committed ${checkpoint} checkpoint`, async t => {
    const { db, file, make } = setup(t);
    const operation = checkpoint === "stage" ? await make().reserve(session, company) : (await freshStage(make(), session, company, workbook, statement)).operation;
    const run = spawnSync(process.execPath, ["-e", `
      const data = JSON.parse(process.argv[1]);
      const { DocumentaryIntakeRuntimeV1 } = require(data.intake);
      const { DocumentaryAuthorizationRuntimeV1 } = require(data.authority);
      const guard = globalThis[Symbol.for("planneragent.oneshot.offline.network-denial.v1")];
      guard.assertNoUnexpectedAttempts();
      if (data.checkpoint === "issue" || data.checkpoint === "consume") {
        const original = DocumentaryAuthorizationRuntimeV1.prototype[data.checkpoint];
        DocumentaryAuthorizationRuntimeV1.prototype[data.checkpoint] = async function (...args) {
          await original.apply(this, args);
          process.exit(77);
        };
      }
      const intake = new DocumentaryIntakeRuntimeV1(data.file, {
        resource: "evidence:synthetic", purpose: "synthetic-qualification", domain: "synthetic", now: () => data.now,
      });
      (async () => {
        if (data.checkpoint === "stage") {
          const operation = data.operation;
          const result = await intake.stage(data.session, data.company, Buffer.from(data.workbook, "hex"), Buffer.from(data.statement, "hex"), operation);
          require("node:fs").writeSync(1, result.operation);
        } else {
          await intake.resume(data.session, data.operation);
        }
        process.exit(77);
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `, JSON.stringify({
      file, operation, checkpoint, now, session, company,
      workbook: Buffer.from(workbook).toString("hex"), statement: statement.toString("hex"),
      intake: require.resolve("../documentary.intake.runtime.v1"),
      authority: require.resolve("../../operational-identity/authorization/documentary.authorization.runtime.v1"),
    })], { encoding: "utf8", timeout: 5000 });
    assert.equal(run.status, 77, run.stderr);
    assert.deepEqual(counts(db), expected);
    const durableOperation = operation;
    if (checkpoint === "stage") assert.equal(run.stdout, durableOperation);
    assert.deepEqual(await make().resume(session, durableOperation), { operation: durableOperation, status: "ADMITTED" });
    assert.deepEqual(counts(db), [1, 1, 1]);
  });
}

test("revocation cannot enter after finalization reserves the writer", async t => {
  const { db, make, onClock } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  let blocked = false;
  onClock(() => {
    if (blocked) return;
    assert.throws(() => db.exec(removePermission), /database is locked/);
    blocked = true;
  });
  assert.equal((await make().resume(session, operation)).status, "ADMITTED");
  assert.ok(blocked);
  db.exec(removePermission);
  assert.deepEqual(counts(db), [1, 1, 1]);
  assert.deepEqual(await make().resume(session, operation), { operation, status: "ADMITTED" });
});

test("corrective A: lost initial stage response recovers the original operation", async t => {
  const { db, make } = setup(t);
  const operation = await make().reserve(session, company);
  await make().stage(session, company, workbook, statement, operation);
  assert.deepEqual(await make().stage(session, company, workbook, statement, operation), { operation, status: "STAGED" });
  assert.equal(db.prepare("SELECT count(*) AS total FROM documentary_intake_operations").get()?.total, 1);
});

test("corrective B: ownership ending at receipt write holds the winning claim", async t => {
  const { db, make, setTime, onClock } = setup(t);
  const { operation } = await freshStage(make(), session, company, workbook, statement);
  await stopAfterClaim(db, () => make().resume(session, operation));
  const boundary = "2026-01-01T00:00:02.000Z";
  db.prepare("UPDATE oir_tenant_company_ownership SET effective_until = ?").run(boundary);
  let samples = 0;
  onClock(() => { if (++samples === 2) setTime(boundary); });
  assert.equal((await make().resume(session, operation)).status, "HELD");
  assert.deepEqual(counts(db), [1, 1, 0]);
  assert.equal(db.prepare("SELECT reason FROM documentary_intake_holds").get()?.reason, "DOCUMENTARY_SCOPE_INVALID");
});

async function freshStage(runtime: DocumentaryIntakeRuntimeV1, actor: typeof session, scope: typeof company, xlsx: Uint8Array, text: Uint8Array) {
  const operation = await runtime.reserve(actor, scope);
  return runtime.stage(actor, scope, xlsx, text, operation);
}

test("corrective A: concurrent initial staging converges and source substitution fails", async t => {
  const { db, make } = setup(t);
  const operation = await make().reserve(session, company);
  const results = await Promise.all(Array.from({ length: 5 }, () => make().stage(session, company, workbook, statement, operation)));
  assert.deepEqual(results, Array.from({ length: 5 }, () => ({ operation, status: "STAGED" })));
  await assert.rejects(make().stage(session, company, Uint8Array.from(workbook, byte => byte ^ 1), statement, operation), /STAGE_MISMATCH/);
  await assert.rejects(make().stage(session, identifier("CompanyId", "other"), workbook, statement, operation), /SCOPE_INVALID/);
  await assert.rejects(make().stage(session, company, workbook, statement, "unreserved"), /SCOPE_INVALID/);
  assert.equal(db.prepare("SELECT count(*) AS total FROM documentary_intake_operations").get()?.total, 1);
  assert.equal((await make().resume(session, operation)).status, "ADMITTED");
  assert.deepEqual(await make().stage(session, company, workbook, statement, operation), { operation, status: "STAGED" });
  assert.equal((await make().resume(session, operation)).status, "ADMITTED");
  assert.deepEqual(counts(db), [1, 1, 1]);
  t.diagnostic("Five initial staging calls converged; later retry preserved the single consumed claim.");
});

test("corrective A: identical bytes do not collapse distinct operations", async t => {
  const { db, make } = setup(t);
  const a = await make().reserve(session, company);
  const b = await make().reserve(session, company);
  assert.notEqual(a, b);
  await make().stage(session, company, workbook, statement, a);
  await make().stage(session, company, workbook, statement, b);
  const rows = db.prepare("SELECT manifest_json FROM documentary_intake_operations ORDER BY operation_id").all();
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0]?.manifest_json, rows[1]?.manifest_json);
  assert.equal((await make().resume(session, a)).status, "ADMITTED");
  assert.equal((await make().resume(session, b)).status, "ADMITTED");
  assert.deepEqual(counts(db), [2, 2, 2]);
});

for (const scenario of ["replacement", "ambiguity", "unaffected"] as const) {
  test(`corrective B: scheduled ownership ${scenario} at receipt write`, async t => {
    const { db, make, setTime, onClock } = setup(t);
    const { operation } = await freshStage(make(), session, company, workbook, statement);
    await stopAfterClaim(db, () => make().resume(session, operation));
    const boundary = "2026-01-01T00:00:02.000Z";
    db.exec(`INSERT INTO oir_tenants VALUES ('scheduled-tenant', '${scenario === "unaffected" ? "SUSPENDED" : "ACTIVE"}', '${start}')`);
    if (scenario === "replacement") db.prepare("UPDATE oir_tenant_company_ownership SET effective_until = ?").run(boundary);
    db.prepare(`INSERT INTO oir_tenant_company_ownership VALUES ('synthetic-company', 'scheduled-tenant', ?, ?, 'scheduled-owner')`)
      .run(boundary, "2026-01-01T00:00:03.000Z");
    let samples = 0;
    onClock(() => { if (++samples === 2) setTime(boundary); });
    const admitted = scenario === "unaffected";
    assert.equal((await make().resume(session, operation)).status, admitted ? "ADMITTED" : "HELD");
    assert.deepEqual(counts(db), [1, 1, admitted ? 1 : 0]);
    if (!admitted) {
      setTime("2026-01-01T00:00:03.000Z");
      assert.equal((await make().resume(session, operation)).status, "HELD");
      assert.deepEqual(counts(db), [1, 1, 0]);
    }
    t.diagnostic(JSON.stringify({ scenario, boundary, outcome: admitted ? "ADMITTED" : "HELD", counts: counts(db) }));
  });
}

test("corrective A: retry retains the original acquisition and participation and rejects reselection", async t => {
  const { db, make, setTime } = setup(t);
  const operation = await make().reserve(session, company);
  await make().stage(session, company, workbook, statement, operation);
  const original = db.prepare("SELECT acquired_at, scope_json FROM documentary_intake_operations WHERE operation_id = ?").get(operation);
  const later = "2026-01-01T00:00:02.000Z";
  setTime(later);
  await make().stage(session, company, workbook, statement, operation);
  assert.deepEqual(db.prepare("SELECT acquired_at, scope_json FROM documentary_intake_operations WHERE operation_id = ?").get(operation), original);
  db.exec(`UPDATE oir_company_selections SET invalidated_at = '${later}', invalidation_reason = 'RESELECTED';
    INSERT INTO oir_company_selections (company_selection_id, session_id, principal_id,
    membership_id, company_id, selected_at, selection_reference) VALUES (
    'corrective-reselection', 'synthetic-session', 'synthetic-principal', 'synthetic-membership', 'synthetic-company',
    '${later}', 'corrective-selection-reference');`);
  await assert.rejects(make().stage(session, company, workbook, statement, operation), /SCOPE_INVALID/);
  assert.deepEqual(db.prepare("SELECT acquired_at, scope_json FROM documentary_intake_operations WHERE operation_id = ?").get(operation), original);
});
