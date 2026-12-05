/**
 * One teaching assignment of one routine version (Step 54, Step 55). Admin-only.
 *   PATCH  — replace its teacher/course/batch/section, with the same checks
 *            as POST (404 / 400 / 409). Its remembered `semester` (Step 55)
 *            follows the batch: a new batch records that batch's current
 *            semester; the same batch keeps the stored one, filling it in
 *            from the batch only when none was recorded.
 *   DELETE — remove the assignment only. It never touches sessions: a class
 *            that matched it stays in the routine.
 *
 * Both check that the assignment really belongs to the version in the URL,
 * so a mismatched pair is a 404 rather than an edit to another version.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { checkAssignment, normaliseSection } from "@/lib/services/assignments";
import { assignmentSchema } from "@/lib/validation/assignment";

type Params = { params: Promise<{ id: string; assignmentId: string }> };

function parseIds(id: string, assignmentId: string): { versionId: number; assignmentId: number } | null {
  const versionId = Number(id);
  const assignment = Number(assignmentId);
  if (!Number.isInteger(versionId) || versionId <= 0) return null;
  if (!Number.isInteger(assignment) || assignment <= 0) return null;
  return { versionId, assignmentId: assignment };
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (session?.user?.role !== "ADMIN") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { id: rawId, assignmentId: rawAssignmentId } = await params;
  const ids = parseIds(rawId, rawAssignmentId);
  if (!ids) {
    return NextResponse.json({ ok: false, error: "Invalid id" }, { status: 400 });
  }

  try {
    const body = await req.json();
    const parsed = assignmentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid input", details: z.flattenError(parsed.error) },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = await db.teachingAssignment.findUnique({ where: { id: ids.assignmentId } });
    if (!existing || existing.versionId !== ids.versionId) {
      return NextResponse.json({ ok: false, error: "Assignment not found" }, { status: 404 });
    }

    const checked = await checkAssignment(ids.versionId, parsed.data, ids.assignmentId);
    if ("error" in checked) {
      return NextResponse.json({ ok: false, error: checked.error }, { status: checked.status });
    }

    const { teacherId, courseId, batchId, section } = parsed.data;
    const semester =
      batchId !== existing.batchId ? checked.batch.semester : (existing.semester ?? checked.batch.semester);
    const updated = await db.teachingAssignment.update({
      where: { id: ids.assignmentId },
      data: { teacherId, courseId, batchId, section: normaliseSection(section), semester },
    });

    return NextResponse.json({ ok: true, data: updated });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Failed to update assignment" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (session?.user?.role !== "ADMIN") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { id: rawId, assignmentId: rawAssignmentId } = await params;
  const ids = parseIds(rawId, rawAssignmentId);
  if (!ids) {
    return NextResponse.json({ ok: false, error: "Invalid id" }, { status: 400 });
  }

  try {
    const db = getDb();
    const existing = await db.teachingAssignment.findUnique({ where: { id: ids.assignmentId } });
    if (!existing || existing.versionId !== ids.versionId) {
      return NextResponse.json({ ok: false, error: "Assignment not found" }, { status: 404 });
    }

    await db.teachingAssignment.delete({ where: { id: ids.assignmentId } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Failed to delete assignment" }, { status: 500 });
  }
}
