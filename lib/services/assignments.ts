/**
 * Teaching assignments (Step 54) — who teaches which course to which batch
 * and section in one routine version. Planning data only: nothing here is
 * read by the session API, the conflict/capacity checks or the section
 * rules, so a class can always be scheduled with or without one.
 *
 * The routes under /api/admin/versions/[id]/assignments share these helpers
 * so POST, PATCH and "fill" apply the same checks and the same notion of
 * "already exists".
 *
 * Step 55 — every assignment also remembers its batch's semester label at
 * the time it was written (`semester`). Batches move up one semester each
 * term but a course stays in its semester, so "Copy from version…" uses
 * that label to send each assignment to the batch that is in the same
 * semester *now* (planCopy), instead of to the batch it was made for.
 */
import { getDb } from "@/lib/db";
import { isValidSectionFor, sectionErrorFor } from "@/lib/ui/sections";
import type { AssignmentInput } from "@/lib/validation/assignment";

/** The four fields that identify an assignment within its version. */
export type AssignmentKey = { teacherId: number; courseId: number; batchId: number; section: string | null };

export function normaliseSection(section: string | null | undefined): string | null {
  return section?.trim() || null;
}

function keyString(k: AssignmentKey): string {
  return `${k.teacherId}|${k.courseId}|${k.batchId}|${k.section ?? ""}`;
}

/**
 * The number in a semester label — 5 for "5th", null when there is none.
 * The same rule as lib/ui/bandColors.ts's private helper (first run of
 * digits), kept here so copying never depends on a display file.
 */
export function semesterNumber(label: string | null | undefined): number | null {
  const match = label?.match(/\d+/);
  return match ? parseInt(match[0], 10) : null;
}

type CheckedBatch = { id: number; name: string; semester: string; sectionCount: number };

/**
 * Everything POST and PATCH check before writing, in the order the step
 * lists them: the teacher, course and batch exist (404), the section fits
 * the batch (400), and the same assignment isn't already there (409).
 * `exceptId` lets PATCH ignore the row being edited. On success it returns
 * the batch it loaded, so the caller can record the batch's semester
 * without reading it again.
 */
export async function checkAssignment(
  versionId: number,
  input: AssignmentInput,
  exceptId?: number
): Promise<{ status: 400 | 404 | 409; error: string } | { batch: CheckedBatch }> {
  const db = getDb();
  const [teacher, course, batch] = await Promise.all([
    db.teacher.findUnique({ where: { id: input.teacherId } }),
    db.course.findUnique({ where: { id: input.courseId } }),
    db.batch.findUnique({ where: { id: input.batchId } }),
  ]);
  if (!teacher) return { status: 404, error: "Teacher not found" };
  if (!course) return { status: 404, error: "Course not found" };
  if (!batch) return { status: 404, error: "Batch not found" };

  const section = normaliseSection(input.section);
  if (!isValidSectionFor(batch.sectionCount, section)) {
    return { status: 400, error: sectionErrorFor(batch) };
  }

  // MySQL/TiDB treat NULLs as distinct, so the unique key alone doesn't
  // stop a second identical row for a batch without sections — this
  // lookup (with `section: null` matching IS NULL) is what does.
  const duplicate = await db.teachingAssignment.findFirst({
    where: {
      versionId,
      teacherId: input.teacherId,
      courseId: input.courseId,
      batchId: input.batchId,
      section,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
  });
  if (duplicate) return { status: 409, error: "This assignment already exists" };

  return { batch };
}

// ── Copy planning (Step 55) ────────────────────────────────────────────

/** One assignment (or class combination) of the version being copied from. */
export type CopySource = AssignmentKey & { semester: string | null };
export type CopyBatch = { id: number; name: string; semester: string; sectionCount: number };

export type CopyReason = "semester" | "no-semester-recorded" | "no-batch-in-semester" | "several-batches-in-semester";

export type CopyGroup = {
  /** Identifies the group in a batchMap: "<sourceBatchId>:<semesterThen>" ("" when not recorded). */
  key: string;
  sourceBatchId: number;
  sourceBatchName: string;
  semesterThen: string | null;
  count: number;
  suggestedTargetId: number | null;
  reason: CopyReason;
};

export type PlannedRow = AssignmentKey & {
  /** The target batch's current semester label — what the new row records. */
  semester: string | null;
  sectionChanged: boolean;
  fromBatchId: number;
  fromSection: string | null;
};

/**
 * sourceBatchId → targetBatchId, or null to skip. Keys are a source batch
 * id ("27"), which applies to every group of that batch, or a group's own
 * `key` ("27:5th", "27:"), which wins over the plain id — needed only when
 * one batch's rows were made in different semesters and so form two
 * groups that may have to go to different batches.
 */
export type BatchMap = Record<string | number, number | null>;

export function copyGroupKey(sourceBatchId: number, semesterThen: string | null): string {
  return `${sourceBatchId}:${semesterThen ?? ""}`;
}

/**
 * Pure planning for "Copy from version…" — no database inside, so it can
 * be tested on in-memory data.
 *
 * Groups the source rows by source batch + the semester they were made in,
 * and suggests for each group the batch that is in that semester now:
 *   - semester recorded, exactly one batch has that semester number now → it
 *   - semester recorded, no batch has it any more → null (skip)
 *   - semester recorded, several batches share it → null (the admin picks)
 *   - semester not recorded → the same batch (the Step 54 behaviour)
 *
 * Each row then goes to `batchMap`'s choice for its group if there is one
 * (null = skip), otherwise to the suggestion. When the target batch differs
 * from the source, a section the target can't use is translated: an
 * unsectioned target takes null, a sectioned target takes "Both" for a row
 * that had none. Anything still invalid is left for the caller to count.
 */
export function planCopy(
  source: CopySource[],
  batches: CopyBatch[],
  batchMap?: BatchMap
): { groups: CopyGroup[]; rows: PlannedRow[]; skippedNoTarget: number } {
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const batchesInSemester = new Map<number, CopyBatch[]>();
  for (const b of batches) {
    const n = semesterNumber(b.semester);
    if (n === null) continue;
    if (!batchesInSemester.has(n)) batchesInSemester.set(n, []);
    batchesInSemester.get(n)!.push(b);
  }

  const groups = new Map<string, CopyGroup>();
  for (const row of source) {
    const semesterThen = row.semester?.trim() || null;
    const key = copyGroupKey(row.batchId, semesterThen);
    const existing = groups.get(key);
    if (existing) {
      existing.count++;
      continue;
    }

    let suggestedTargetId: number | null;
    let reason: CopyReason;
    const n = semesterNumber(semesterThen);
    if (semesterThen === null || n === null) {
      suggestedTargetId = row.batchId;
      reason = "no-semester-recorded";
    } else {
      const now = batchesInSemester.get(n) ?? [];
      if (now.length === 1) {
        suggestedTargetId = now[0].id;
        reason = "semester";
      } else {
        suggestedTargetId = null;
        reason = now.length === 0 ? "no-batch-in-semester" : "several-batches-in-semester";
      }
    }

    groups.set(key, {
      key,
      sourceBatchId: row.batchId,
      sourceBatchName: batchById.get(row.batchId)?.name ?? `#${row.batchId}`,
      semesterThen,
      count: 1,
      suggestedTargetId,
      reason,
    });
  }

  const targetFor = (group: CopyGroup): number | null => {
    if (batchMap) {
      if (Object.prototype.hasOwnProperty.call(batchMap, group.key)) return batchMap[group.key];
      if (Object.prototype.hasOwnProperty.call(batchMap, String(group.sourceBatchId))) {
        return batchMap[String(group.sourceBatchId)];
      }
    }
    return group.suggestedTargetId;
  };

  const rows: PlannedRow[] = [];
  let skippedNoTarget = 0;
  for (const row of source) {
    const group = groups.get(copyGroupKey(row.batchId, row.semester?.trim() || null))!;
    const targetId = targetFor(group);
    if (targetId === null) {
      skippedNoTarget++;
      continue;
    }

    const fromSection = normaliseSection(row.section);
    const target = batchById.get(targetId);
    let section = fromSection;
    let sectionChanged = false;
    if (target && targetId !== row.batchId && !isValidSectionFor(target.sectionCount, section)) {
      if (target.sectionCount !== 2 && section !== null && ["Sec 1", "Sec 2", "Both"].includes(section)) {
        section = null;
        sectionChanged = true;
      } else if (target.sectionCount === 2 && section === null) {
        section = "Both";
        sectionChanged = true;
      }
    }

    rows.push({
      teacherId: row.teacherId,
      courseId: row.courseId,
      batchId: targetId,
      section,
      semester: target?.semester ?? null,
      sectionChanged,
      fromBatchId: row.batchId,
      fromSection,
    });
  }

  const groupList = [...groups.values()].sort(
    (a, b) =>
      a.sourceBatchName.localeCompare(b.sourceBatchName, undefined, { numeric: true }) ||
      (semesterNumber(a.semesterThen) ?? 0) - (semesterNumber(b.semesterThen) ?? 0)
  );
  return { groups: groupList, rows, skippedNoTarget };
}

/**
 * The existing "fill" rules (Step 54), on in-memory data: a candidate whose
 * teacher/course/batch/section is already in the version — or earlier in
 * this same list — is `skipped`; one whose section doesn't fit its batch's
 * sectionCount (or whose batch is unknown) is `invalid`.
 */
export function partitionCandidates<T extends AssignmentKey>(
  candidates: T[],
  existing: AssignmentKey[],
  sectionCountOf: Map<number, number>
): { toCreate: T[]; skipped: number; invalid: number } {
  const seen = new Set(existing.map(keyString));
  let skipped = 0;
  let invalid = 0;
  const toCreate: T[] = [];
  for (const raw of candidates) {
    const candidate = { ...raw, section: normaliseSection(raw.section) };
    const key = keyString(candidate);
    if (seen.has(key)) {
      skipped++;
      continue;
    }
    const sectionCount = sectionCountOf.get(candidate.batchId);
    if (sectionCount === undefined || !isValidSectionFor(sectionCount, candidate.section)) {
      invalid++;
      continue;
    }
    seen.add(key);
    toCreate.push(candidate);
  }
  return { toCreate, skipped, invalid };
}

/**
 * What a version offers to copy: its assignments with their recorded
 * semesters, or, if it has none, the distinct combinations of its classes
 * with no semester recorded (as in Step 54).
 */
export async function loadCopySource(fromVersionId: number): Promise<CopySource[]> {
  const db = getDb();
  const assignments = await db.teachingAssignment.findMany({
    where: { versionId: fromVersionId },
    select: { teacherId: true, courseId: true, batchId: true, section: true, semester: true },
  });
  if (assignments.length > 0) return assignments;

  const classes = await db.session.findMany({
    where: { versionId: fromVersionId },
    distinct: ["teacherId", "courseId", "batchId", "section"],
    select: { teacherId: true, courseId: true, batchId: true, section: true },
  });
  return classes.map((c) => ({ ...c, semester: null }));
}

export type SectionChange = {
  teacher: string;
  course: string;
  fromBatch: string;
  toBatch: string;
  fromSection: string | null;
  toSection: string | null;
};

export type FillResult = {
  created: number;
  skipped: number;
  invalid: number;
  skippedNoTarget: number;
  /** Created rows whose section had to change to fit the batch they moved to. */
  sectionChanged: SectionChange[];
};

/**
 * "Fill": creates assignments in `versionId` from either its own classes
 * (no `fromVersionId`) or another version — that version's assignments if
 * it has any, otherwise the distinct combinations of its classes.
 *
 * When copying, `batchMap` (from the preview) decides which batch each
 * source group goes to — see planCopy. Without one (an older client), every
 * row stays on its own batch, exactly as in Step 54.
 *
 * Combinations already present are `skipped`; ones whose section doesn't
 * fit the batch's sectionCount are `invalid`; source rows mapped to no
 * batch are `skippedNoTarget`. Every new row records its batch's current
 * semester. Inserts in one transaction.
 */
export async function fillAssignments(
  versionId: number,
  fromVersionId: number | null,
  batchMap?: BatchMap
): Promise<FillResult> {
  const db = getDb();

  const [batches, existing] = await Promise.all([
    db.batch.findMany({ select: { id: true, name: true, semester: true, sectionCount: true } }),
    db.teachingAssignment.findMany({
      where: { versionId },
      select: { teacherId: true, courseId: true, batchId: true, section: true },
    }),
  ]);
  const batchById = new Map(batches.map((b) => [b.id, b]));

  let planned: PlannedRow[];
  let skippedNoTarget = 0;
  if (fromVersionId !== null) {
    const source = await loadCopySource(fromVersionId);
    // No map from the client: keep every row on its own batch (Step 54).
    const map: BatchMap = batchMap ?? Object.fromEntries(source.map((s) => [s.batchId, s.batchId]));
    const plan = planCopy(source, batches, map);
    planned = plan.rows;
    skippedNoTarget = plan.skippedNoTarget;
  } else {
    const classes = await db.session.findMany({
      where: { versionId },
      distinct: ["teacherId", "courseId", "batchId", "section"],
      select: { teacherId: true, courseId: true, batchId: true, section: true },
    });
    planned = classes.map((c) => ({
      ...c,
      semester: batchById.get(c.batchId)?.semester ?? null,
      sectionChanged: false,
      fromBatchId: c.batchId,
      fromSection: normaliseSection(c.section),
    }));
  }

  const { toCreate, skipped, invalid } = partitionCandidates(
    planned,
    existing,
    new Map(batches.map((b) => [b.id, b.sectionCount]))
  );

  // One multi-row INSERT inside the transaction: a separate create per row
  // costs a round-trip each to TiDB Cloud, and a hundred of them ran past
  // Prisma's 5-second transaction limit.
  if (toCreate.length > 0) {
    await db.$transaction([
      db.teachingAssignment.createMany({
        data: toCreate.map((r) => ({
          versionId,
          teacherId: r.teacherId,
          courseId: r.courseId,
          batchId: r.batchId,
          section: r.section,
          semester: r.semester,
        })),
      }),
    ]);
  }

  const changed = toCreate.filter((r) => r.sectionChanged);
  let sectionChanged: SectionChange[] = [];
  if (changed.length > 0) {
    const [teachers, courses] = await Promise.all([
      db.teacher.findMany({ where: { id: { in: [...new Set(changed.map((r) => r.teacherId))] } }, select: { id: true, initials: true } }),
      db.course.findMany({ where: { id: { in: [...new Set(changed.map((r) => r.courseId))] } }, select: { id: true, code: true } }),
    ]);
    const initials = new Map(teachers.map((t) => [t.id, t.initials]));
    const codes = new Map(courses.map((c) => [c.id, c.code]));
    sectionChanged = changed.map((r) => ({
      teacher: initials.get(r.teacherId) ?? `#${r.teacherId}`,
      course: codes.get(r.courseId) ?? `#${r.courseId}`,
      fromBatch: batchById.get(r.fromBatchId)?.name ?? `#${r.fromBatchId}`,
      toBatch: batchById.get(r.batchId)?.name ?? `#${r.batchId}`,
      fromSection: r.fromSection,
      toSection: r.section,
    }));
  }

  return { created: toCreate.length, skipped, invalid, skippedNoTarget, sectionChanged };
}
