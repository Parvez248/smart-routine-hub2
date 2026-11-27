/**
 * Teaching assignments (Step 54) — who teaches which course to which batch
 * and section in one routine version. Planning data only: nothing here is
 * read by the session API, the conflict/capacity checks or the section
 * rules, so a class can always be scheduled with or without one.
 *
 * The routes under /api/admin/versions/[id]/assignments share these helpers
 * so POST, PATCH and "fill" apply the same checks and the same notion of
 * "already exists".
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
 * Everything POST and PATCH check before writing, in the order the step
 * lists them: the teacher, course and batch exist (404), the section fits
 * the batch (400), and the same assignment isn't already there (409).
 * `exceptId` lets PATCH ignore the row being edited. Returns null when the
 * input is fine.
 */
export async function checkAssignment(
  versionId: number,
  input: AssignmentInput,
  exceptId?: number
): Promise<{ status: 400 | 404 | 409; error: string } | null> {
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

  return null;
}

/**
 * "Fill": creates assignments in `versionId` from either its own classes
 * (no `fromVersionId`) or another version — that version's assignments if
 * it has any, otherwise the distinct combinations of its classes.
 * Combinations already present are `skipped`; ones whose section no longer
 * fits the batch's sectionCount are `invalid`. Inserts in one transaction.
 */
export async function fillAssignments(
  versionId: number,
  fromVersionId: number | null
): Promise<{ created: number; skipped: number; invalid: number }> {
  const db = getDb();
  const sourceId = fromVersionId ?? versionId;

  let candidates: AssignmentKey[] = [];
  if (fromVersionId !== null) {
    candidates = await db.teachingAssignment.findMany({
      where: { versionId: fromVersionId },
      select: { teacherId: true, courseId: true, batchId: true, section: true },
    });
  }
  if (candidates.length === 0) {
    candidates = await db.session.findMany({
      where: { versionId: sourceId },
      distinct: ["teacherId", "courseId", "batchId", "section"],
      select: { teacherId: true, courseId: true, batchId: true, section: true },
    });
  }

  const [batches, existing] = await Promise.all([
    db.batch.findMany({ select: { id: true, sectionCount: true } }),
    db.teachingAssignment.findMany({
      where: { versionId },
      select: { teacherId: true, courseId: true, batchId: true, section: true },
    }),
  ]);
  const sectionCountOf = new Map(batches.map((b) => [b.id, b.sectionCount]));
  const seen = new Set(existing.map(keyString));

  let skipped = 0;
  let invalid = 0;
  const toCreate: AssignmentKey[] = [];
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

  // One multi-row INSERT inside the transaction: a separate create per row
  // costs a round-trip each to TiDB Cloud, and a hundred of them ran past
  // Prisma's 5-second transaction limit.
  if (toCreate.length > 0) {
    await db.$transaction([
      db.teachingAssignment.createMany({ data: toCreate.map((data) => ({ ...data, versionId })) }),
    ]);
  }

  return { created: toCreate.length, skipped, invalid };
}
