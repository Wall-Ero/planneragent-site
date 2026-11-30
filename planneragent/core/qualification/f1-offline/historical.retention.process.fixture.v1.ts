import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { zipSync } from "fflate";
import {
  bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1,
} from "../../src/cockpit/operational.signal.evaluation.scope.v1";
import {
  retrieveCanonicalDocumentaryEvidenceV1, type CanonicalDocumentaryEvidenceRetentionV1,
} from "../../src/reality/canonical.documentary.evidence.retention.v1";
import type { CanonicalEffectiveOperationalAuthorityProofV1 } from "../../src/governance/organizational-authority";
import { OFFLINE_READ_SCOPE_V1, type OfflineAdmissionV1, type OfflineRequestV1 } from "./evaluate.v1";
import { readSnapshotV1 } from "./snapshot.v1";

export type HistoricalProfile = "synthetic" | "original";
export type HistoricalSource = Pick<OfflineAdmissionV1, "zip_sha256" | "capture_sha256"> &
  Readonly<{ path: string; profile: HistoricalProfile }>;

export const originalHistoricalIdentity = Object.freeze({
  zip_sha256: "95534e282f6d778d8530bcaf6df3476cf82d6e9e9217779546ec14f192bb3545",
  capture_sha256: "ec3a9a8183a4749843f17c09cf57af9546ac8114188968e583fc04c658e29163",
  acquired_at: "2026-11-27T14:34:21.919Z",
});

export function historicalProfile(value = "synthetic"): HistoricalProfile {
  if (value === "synthetic" || value === "original") return value;
  throw new Error("HISTORICAL_PROFILE_UNSUPPORTED");
}

export function originalHistoricalSource(path: string | undefined): HistoricalSource {
  if (!path || !isAbsolute(path)) throw new Error("HISTORICAL_ORIGINAL_INPUT_REQUIRED");
  const { zip_sha256, capture_sha256 } = originalHistoricalIdentity;
  return { profile: "original", path, zip_sha256, capture_sha256 };
}

export async function readHistoricalSource(source: HistoricalSource): Promise<Uint8Array> {
  if (source.profile === "synthetic") return readFile(source.path);
  let file;
  try {
    if (await realpath(source.path) !== source.path) throw new Error();
    const directory = await stat(dirname(source.path));
    const uid = process.getuid?.();
    if (directory.uid !== uid || (directory.mode & 0o777) !== 0o700) throw new Error();
    file = await open(source.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 ||
        ![0o400, 0o600].includes(info.mode & 0o777) || info.size < 1 || info.size > 65_536) throw new Error();
    // A bounded read also prevents an in-place file extension from bypassing the size check.
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== info.size) throw new Error();
    return bytes.subarray(0, bytesRead);
  } catch {
    throw new Error("HISTORICAL_ORIGINAL_INPUT_UNAVAILABLE_OR_NOT_PRIVATE");
  } finally {
    await file?.close();
  }
}

export async function preflightOriginalHistoricalSource(path: string | undefined) {
  const source = originalHistoricalSource(path);
  const snapshot = readSnapshotV1(await readHistoricalSource(source), source, "DEV-02");
  if (snapshot.registryReadCompletedAt !== originalHistoricalIdentity.acquired_at) {
    throw new Error("HISTORICAL_ORIGINAL_ACQUISITION_MISMATCH");
  }
  return source;
}
type EvaluationContext = Awaited<ReturnType<typeof historicalEvaluationContext>>;
type RetentionAnchor = Readonly<{
  retention_id: string;
  retention_digest: string;
  context: EvaluationContext;
}>;

export const historicalDigest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const encode = (text: string) => new TextEncoder().encode(text);
const jsonBytes = (value: unknown) => encode(JSON.stringify(value));

export function createHistoricalProcessFiles(directory: string) {
  async function write(name: string, value: unknown) {
    await writeFile(join(directory, name), jsonBytes(value), { flag: "wx", mode: 0o600 });
  }
  async function read<T>(name: string, expectedDigest?: string): Promise<T> {
    const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.()) {
        throw new Error("HISTORICAL_ARTIFACT_NOT_PRIVATE");
      }
      const bytes = await file.readFile();
      if (expectedDigest !== undefined && historicalDigest(bytes) !== expectedDigest) {
        throw new Error("HISTORICAL_ANCHOR_CHANGED");
      }
      return JSON.parse(bytes.toString("utf8")) as T;
    } finally {
      await file.close();
    }
  }
  return {
    writeRetention: (value: CanonicalDocumentaryEvidenceRetentionV1) => write("retention.json", value),
    readRetention: () => read<CanonicalDocumentaryEvidenceRetentionV1>("retention.json"),
    writeAnchor: (value: RetentionAnchor) => write("anchor.json", value),
    readAnchor: (digest: string) => read<RetentionAnchor>("anchor.json", digest),
    writeProof: (value: CanonicalEffectiveOperationalAuthorityProofV1) => write("proof.json", value),
    readProof: () => read<CanonicalEffectiveOperationalAuthorityProofV1>("proof.json"),
    writeProcess: (phase: "A" | "B", value: { pid: number; seccomp: number; filters: number }) => write(`process-${phase}.json`, value),
    readProcess: (phase: "A" | "B") => read<{ pid: number; seccomp: number; filters: number }>(`process-${phase}.json`),
  };
}

export function runHistoricalProcess(phase: "A" | "B", directory: string, source: HistoricalSource, anchorDigest?: string) {
  const require = createRequire(import.meta.url);
  const cli = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  const preload = require.resolve("../teacher-one-shot/offline.network-deny.cjs");
  // Pass only the selected source; keep unrelated inputs, credentials and IPC out of the child.
  const report = execFileSync(process.execPath, [`--require=${preload}`, cli, "run",
    "--config", "qualification/f1-offline/vitest.config.mts", "--pool", "threads", "--reporter", "json", "-t", `retention subprocess ${phase}`], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      F1_OFFLINE_CACHE_DIR: join(directory, "vite-cache"),
      F1_RETENTION_PHASE: phase,
      F1_RETENTION_PROFILE: source.profile,
      F1_RETENTION_DIRECTORY: directory,
      F1_RETENTION_SOURCE: source.path,
      F1_RETENTION_ZIP_SHA256: source.zip_sha256,
      F1_RETENTION_CAPTURE_SHA256: source.capture_sha256,
      F1_RETENTION_ANCHOR_SHA256: anchorDigest,
    },
    timeout: 20_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { numPassedTests, numFailedTests } = JSON.parse(report) as { numPassedTests: number; numFailedTests: number };
  if (numFailedTests !== 0) throw new Error("HISTORICAL_SUBPROCESS_FAILED");
  return numPassedTests;
}

type VerifiedSnapshot = ReturnType<typeof readSnapshotV1>;

export async function historicalEvaluationContext(
  request: OfflineRequestV1, admission: OfflineAdmissionV1, snapshot: VerifiedSnapshot, evaluatedAt: string,
) {
  const scope = await createOperationalSignalEvaluationScopeV1({
    version: 1, scope_type: "REQUEST_DATASET", request_id: request.request_id, company_id: request.company_id,
    domain: OFFLINE_READ_SCOPE_V1.domain, evidence_selection_ref: admission.reference, source_snapshot_ref: snapshot.snapshotRef,
  });
  const evaluation_scope = await bindOperationalSignalsToScopeV1({
    scope, request_id: request.request_id, company_id: request.company_id,
    evidence_as_of: snapshot.packageAcquiredAt, evaluated_at: evaluatedAt,
  });
  return { tenant_id: request.tenant_id, evaluation_scope, composition: null };
}

export async function retrieveHistoricalProcessResult(input: Readonly<{
  request: OfflineRequestV1;
  admission: OfflineAdmissionV1;
  evaluatedAt: string;
  authorize: () => Promise<"DENIED" | "HISTORICAL_ONLY">;
  readAnchor: () => Promise<RetentionAnchor>;
  readRetention: () => Promise<CanonicalDocumentaryEvidenceRetentionV1>;
  readSource: () => Promise<Uint8Array>;
}>) {
  const { request, admission } = input;
  if (await input.authorize() !== "HISTORICAL_ONLY") return { outcome: "DENIED" } as const;
  if (request.question === "CURRENT_STATUS") {
    return { outcome: "ABSTAINED", reason: "HISTORICAL_ONLY", current_next_step_candidate_id: null } as const;
  }
  if (request.tenant_id !== admission.tenant_id || request.company_id !== admission.company_id ||
      request.scope !== admission.scope) return { outcome: "DENIED" } as const;
  const anchor = await input.readAnchor();
  if (anchor.context.evaluation_scope.scope.request_id !== request.request_id) return { outcome: "DENIED" } as const;

  // Retention contains row lineage, not cell values. Read the admitted ZIP again after authorization.
  const snapshot = readSnapshotV1(await input.readSource(), admission, request.scope);
  const context = await historicalEvaluationContext(request, admission, snapshot, input.evaluatedAt);
  if (JSON.stringify(context) !== JSON.stringify(anchor.context)) throw new Error("HISTORICAL_CONTEXT_CHANGED");
  const retained = await input.readRetention();
  if (retained.retention_digest !== anchor.retention_digest) throw new Error("HISTORICAL_RETENTION_DIGEST_CHANGED");
  const rows = [snapshot.stream, ...snapshot.tasks];
  const authenticatedRows = await Promise.all(rows.map(async row => {
    const documentary_ref = `${snapshot.snapshotRef}/${row.reference}`;
    const { entry } = await retrieveCanonicalDocumentaryEvidenceV1(retained, documentary_ref, {
      ...context, retention_id: anchor.retention_id,
    });
    if (entry.original_source_identity_ref !== snapshot.sourceIdentity ||
        entry.source_document_digest !== admission.capture_sha256 ||
        entry.documentary_acquired_at !== snapshot.registryReadCompletedAt ||
        entry.source_observation_time.kind !== "UNKNOWN" ||
        !entry.introduction.provenance_refs.includes(snapshot.snapshotRef) ||
        !entry.introduction.provenance_refs.includes(admission.reference)) {
      throw new Error("HISTORICAL_ROW_LINEAGE_CHANGED");
    }
    return { ...row, documentary_ref };
  }));
  return {
    outcome: "HISTORICAL_OBSERVATION", status_basis: "REGISTRY_REPORTED", source_observation_time: "UNKNOWN",
    current_next_step_candidate_id: null, grants_authority: false, grants_execution: false,
    retention_id: anchor.retention_id, evaluation_cutoff: context.evaluation_scope.evidence_as_of,
    evaluated_at: context.evaluation_scope.evaluated_at, registry_acquired_at: snapshot.registryReadCompletedAt,
    registry_modified_at: snapshot.registryModifiedAt, rows: authenticatedRows,
  } as const;
}

export async function createSyntheticHistoricalZip(directory: string): Promise<HistoricalSource> {
  const registryAcquiredAt = "2026-11-27T14:20:00.000Z";
  const packageAcquiredAt = "2026-11-27T14:25:00.000Z";
  const tables = [
    ["01_Filoni", 12, ["ID", "Stato"], ["DEV-02", "SYNTHETIC_REPORTED"]],
    ["02_Next_Actions", 9, ["Task ID", "Filone", "Status", "Criterio di accettazione"],
      ["SYNTHETIC-TASK", "DEV-02", "SYNTHETIC_PENDING", "Synthetic criterion"]],
    ["04_Governance", 3, ["Field"], []],
    ["05_Checkpoints", 7, ["Field"], []],
    ["06_Fonti", 3, ["Field"], []],
  ] as const;
  const files: Record<string, Uint8Array> = {};
  const sourceTables = tables.map(([sheet, width, header, row], index) => {
    const pad = (cells: readonly string[]) => [...cells, ...Array<string>(width - cells.length).fill("")];
    const rows = [[1, pad(header)], ...(row.length ? [[3, pad(row)]] : [])] as [number, string[]][];
    files[`${sheet}.csv`] = encode(rows.map(([, cells]) => cells.join(",") + "\n").join(""));
    return { sheet, sheet_id: index + 1, rows };
  });
  const registry = {
    id: "synthetic:f1:registry", modified_time_before: "2026-11-27T14:10:00.000Z",
    modified_time_after: "2026-11-27T14:10:00.000Z", provider_revision: null,
    read_started_at: "2026-11-27T14:19:00.000Z", read_completed_at: registryAcquiredAt,
    scanned_ranges: tables.map(([sheet, width]) => `${sheet}!A1:${String.fromCharCode(64 + width)}200`),
    repeated_selected_rows_equal: true, cell_type: "stringValue",
  };
  const roadmap = { id: "synthetic:f1:roadmap", revision_id: "synthetic:f1:revision", read_completed_at: packageAcquiredAt };
  files["source_capture.json"] = jsonBytes({
    scope: "DEV-02", registry: { ...registry, tables: sourceTables }, roadmap: { ...roadmap, excerpts: [] },
  });
  const capture_sha256 = historicalDigest(files["source_capture.json"]);
  for (const name of ["README.txt", "evaluation_contract.json", "expected_observation.json", "verification_report.json"]) {
    files[name] = jsonBytes({ fixture: "synthetic" });
  }
  files["manifest.json"] = jsonBytes({
    manifest_version: "F1-DEV02-20261127/1", snapshot_id: `work-registry-dev02-capture:sha256:${capture_sha256}`,
    source_capture_sha256_connector: capture_sha256, source_capture_sha256_verified: capture_sha256,
    scope: { stream_ids: ["DEV-02"], task_ids: ["SYNTHETIC-TASK"] },
    artifacts: Object.fromEntries(Object.entries(files).map(([name, bytes]) =>
      [name, { size_bytes: bytes.length, sha256: historicalDigest(bytes) }])),
    registry, roadmap: { ...roadmap, sections: [] },
    row_maps: sourceTables.map(({ sheet, sheet_id, rows }) => ({
      artifact: `${sheet}.csv`, source_sheet: sheet, source_sheet_id: sheet_id,
      csv_row_to_original_sheet_row: rows.map(([row]) => row), first_source_column: "A", header_csv_row: 1,
      cell_value_type: "stringValue",
    })),
  });
  files["SHA256SUMS.txt"] = encode(Object.entries(files).map(([name, bytes]) =>
    `${historicalDigest(bytes)}  ${name}\n`).join(""));
  const zip = zipSync(files);
  const path = join(directory, "synthetic-source.zip");
  await writeFile(path, zip, { flag: "wx", mode: 0o600 });
  return { profile: "synthetic", path, zip_sha256: historicalDigest(zip), capture_sha256 };
}

export async function historicalProcessIdentity() {
  // Probe the inherited OS filter below the Node preload, without opening or connecting a socket.
  execFileSync("python3", ["-c", `
import errno, socket
for family in (socket.AF_INET, socket.AF_INET6):
    try:
        socket.socket(family).close()
    except OSError as error:
        if error.errno == errno.EPERM:
            continue
        raise
    raise SystemExit("socket creation unexpectedly allowed")
`], { stdio: ["ignore", "ignore", "pipe"] });
  const status = await readFile("/proc/self/status", "utf8");
  return {
    pid: process.pid,
    seccomp: Number(/^Seccomp:\s*(\d+)/m.exec(status)?.[1]),
    filters: Number(/^Seccomp_filters:\s*(\d+)/m.exec(status)?.[1]),
  };
}
