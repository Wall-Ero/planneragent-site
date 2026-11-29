import { createHash } from "node:crypto";
import { unzipSync } from "fflate";

const TABLES = {
  "01_Filoni": 12,
  "02_Next_Actions": 9,
  "04_Governance": 3,
  "05_Checkpoints": 7,
  "06_Fonti": 3,
} as const;
const SHEETS = Object.keys(TABLES) as (keyof typeof TABLES)[];
const SOURCE = "source_capture.json";
const MANIFEST = "manifest.json";
const SUMS = "SHA256SUMS.txt";
const ARTIFACTS = [
  ...SHEETS.map(sheet => `${sheet}.csv`), SOURCE,
  "README.txt", "evaluation_contract.json", "expected_observation.json", "verification_report.json",
];
const FILES = [...ARTIFACTS, MANIFEST, SUMS];
const MAX_BYTES = 65536;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const isDigest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function canonicalInstant(value: string): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

type SourceRow = readonly [number, readonly string[]];
type Table = Readonly<{ sheet: string; sheet_id: number; rows: readonly SourceRow[] }>;
type RegistryMetadata = Readonly<{
  id: string;
  modified_time_before: string;
  modified_time_after: string;
  provider_revision: null;
  read_started_at: string;
  read_completed_at: string;
  scanned_ranges: readonly string[];
  repeated_selected_rows_equal: true;
  cell_type: "stringValue";
}>;
type Capture = Readonly<{
  scope: string;
  registry: RegistryMetadata & { tables: readonly Table[] };
  roadmap: {
    id: string;
    revision_id: string;
    read_completed_at: string;
    excerpts: readonly { section: string }[];
  };
}>;
type RowMap = Readonly<{
  artifact: string;
  source_sheet: string;
  source_sheet_id: number;
  csv_row_to_original_sheet_row: readonly number[];
  first_source_column: string;
  header_csv_row: number;
  cell_value_type: string;
}>;
type Manifest = Readonly<{
  manifest_version: string;
  snapshot_id: string;
  source_capture_sha256_connector: string;
  source_capture_sha256_verified: string;
  registry: RegistryMetadata;
  roadmap: Omit<Capture["roadmap"], "excerpts"> & { sections: readonly string[] };
  scope: { stream_ids: readonly string[]; task_ids: readonly string[] };
  artifacts: Record<string, { sha256: string; size_bytes: number }>;
  row_maps: readonly RowMap[];
}>;

function requireLineage(condition: unknown): asserts condition {
  if (!condition) throw new Error("SNAPSHOT_LINEAGE_INCOHERENT");
}

function same(left: readonly unknown[], right: readonly unknown[]): boolean {
  return Array.isArray(left) && left.length === right.length && left.every((item, index) => item === right[index]);
}

// The package exports the captured string cells as UTF-8, with minimal CSV quoting and LF records.
function csvCell(value: string): string {
  return /[,"\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function verifyTable(table: Table, map: RowMap | undefined, csv: string, width: number, sheet: string) {
  requireLineage(map && map.artifact === `${sheet}.csv` && map.source_sheet === sheet &&
    Number.isSafeInteger(table.sheet_id) && table.sheet_id > 0 && map.source_sheet_id === table.sheet_id &&
    map.first_source_column === "A" && map.header_csv_row === 1 && map.cell_value_type === "stringValue");
  const rows = table.rows;
  requireLineage(Array.isArray(rows) && rows[0]?.[0] === 1 &&
    rows.every((row, index) => Array.isArray(row) && row.length === 2 &&
      Number.isSafeInteger(row[0]) && row[0] >= 1 && row[0] <= 200 &&
      (index === 0 || row[0] > rows[index - 1]![0]) &&
      Array.isArray(row[1]) && row[1].length === width && row[1].every(cell => typeof cell === "string")));
  requireLineage(same(map.csv_row_to_original_sheet_row, rows.map(([row]) => row)) &&
    rows.map(([, cells]) => cells.map(csvCell).join(",") + "\n").join("") === csv);
}

function selectRows(table: Table, names: readonly string[]) {
  const header = table.rows[0]![1];
  const columns = names.map(name => header.indexOf(name));
  requireLineage(columns.every((index, i) => index >= 0 && header.lastIndexOf(names[i]!) === index));
  return table.rows.slice(1).map(([row, cells]) => ({
    reference: `${table.sheet}!A${row}:${String.fromCharCode(64 + cells.length)}${row}`,
    cells: columns.map(index => cells[index]!),
  }));
}

export function readSnapshotV1(
  bytes: Uint8Array,
  admitted: Readonly<{ zip_sha256: string; capture_sha256: string }>,
  scope: string,
) {
  if (bytes.length > MAX_BYTES || sha256(bytes) !== admitted.zip_sha256) {
    throw new Error("SNAPSHOT_DIGEST_MISMATCH");
  }
  const seen = new Set<string>();
  const files = unzipSync(bytes, { filter(file) {
    requireLineage(FILES.includes(file.name) && !seen.has(file.name) && file.originalSize <= MAX_BYTES);
    seen.add(file.name);
    return true;
  } });
  requireLineage(same(Object.keys(files).sort(), [...FILES].sort()));
  const read = (name: string) => decoder.decode(files[name]!);
  const checksums = read(SUMS).trimEnd().split("\n");
  requireLineage(checksums.length === FILES.length - 1 && checksums.every((line) =>
    /^[0-9a-f]{64}  [0-9A-Za-z_.-]+$/u.test(line)));
  const summed = new Map(checksums.map(line => [line.slice(66), line.slice(0, 64)]));
  requireLineage(same([...summed.keys()].sort(), FILES.filter(name => name !== SUMS).sort()));
  for (const [name, digest] of summed) requireLineage(sha256(files[name]!) === digest);
  if (summed.get(SOURCE) !== admitted.capture_sha256) throw new Error("SNAPSHOT_DIGEST_MISMATCH");

  const manifest: Manifest = JSON.parse(read(MANIFEST));
  const capture: Capture = JSON.parse(read(SOURCE));
  const snapshotRef = `work-registry-dev02-capture:sha256:${admitted.capture_sha256}`;
  requireLineage(manifest.manifest_version === "F1-DEV02-20261127/1" &&
    manifest.snapshot_id === snapshotRef && capture.scope === scope &&
    same(manifest.scope.stream_ids, [scope]) &&
    manifest.source_capture_sha256_connector === admitted.capture_sha256 &&
    manifest.source_capture_sha256_verified === admitted.capture_sha256 &&
    same(Object.keys(manifest.artifacts).sort(), [...ARTIFACTS].sort()));
  for (const name of ARTIFACTS) {
    const artifact = manifest.artifacts[name];
    requireLineage(artifact?.size_bytes === files[name]!.length && artifact.sha256 === summed.get(name));
  }

  const { tables, ...registry } = capture.registry;
  const { excerpts, ...roadmap } = capture.roadmap;
  requireLineage(typeof registry.id === "string" && registry.id.length > 0 &&
    canonicalInstant(registry.read_started_at) && canonicalInstant(registry.read_completed_at) &&
    canonicalInstant(registry.modified_time_before) && registry.modified_time_before === registry.modified_time_after &&
    registry.modified_time_after <= registry.read_started_at && registry.read_started_at <= registry.read_completed_at &&
    registry.repeated_selected_rows_equal === true && registry.provider_revision === null && registry.cell_type === "stringValue" &&
    same(registry.scanned_ranges, SHEETS.map(sheet => `${sheet}!A1:${String.fromCharCode(64 + TABLES[sheet])}200`)) &&
    Object.entries(registry).every(([key, value]) => key === "scanned_ranges" || manifest.registry[key as keyof RegistryMetadata] === value) &&
    same(manifest.registry.scanned_ranges, registry.scanned_ranges) &&
    canonicalInstant(roadmap.read_completed_at) && roadmap.read_completed_at >= registry.read_completed_at &&
    Boolean(roadmap.id && roadmap.revision_id) &&
    Object.entries(roadmap).every(([key, value]) => manifest.roadmap[key as keyof typeof roadmap] === value) &&
    same(manifest.roadmap.sections, excerpts.map(excerpt => excerpt.section)));
  requireLineage(Array.isArray(tables) && tables.length === SHEETS.length &&
    Array.isArray(manifest.row_maps) && manifest.row_maps.length === SHEETS.length &&
    new Set(tables.map(table => table.sheet_id)).size === SHEETS.length);
  const bySheet = new Map(tables.map(table => [table.sheet, table]));
  for (const sheet of SHEETS) {
    const table = bySheet.get(sheet);
    requireLineage(table);
    verifyTable(table, manifest.row_maps.find(map => map.source_sheet === sheet), read(`${sheet}.csv`), TABLES[sheet], sheet);
  }

  const streams = selectRows(bySheet.get("01_Filoni")!, ["ID", "Stato"]);
  const tasks = selectRows(bySheet.get("02_Next_Actions")!, ["Task ID", "Filone", "Status", "Criterio di accettazione"]);
  const taskIds = tasks.map(({ cells }) => cells[0]);
  requireLineage(streams.length === 1 && streams[0]!.cells[0] === scope && streams[0]!.cells[1] &&
    tasks.length > 0 && tasks.every(({ cells: [id, stream, status, criterion] }) => id && stream === scope && status && criterion) &&
    new Set(taskIds).size === taskIds.length && same(manifest.scope.task_ids, taskIds));

  return {
    snapshotRef,
    sourceIdentity: registry.id,
    registryReadCompletedAt: registry.read_completed_at,
    packageAcquiredAt: roadmap.read_completed_at,
    registryModifiedAt: registry.modified_time_after,
    stream: { id: scope, status: streams[0]!.cells[1]!, reference: streams[0]!.reference },
    tasks: tasks.map(({ cells, reference }) => ({
      id: cells[0]!, status: cells[2]!, acceptance_criterion: cells[3]!, reference,
    })),
  };
}
