/**
 * A routine version's teaching assignments (Step 54) — who teaches which
 * course to which batch/section. Admin-only.
 *   GET  — this version's assignments, each with how many of the version's
 *          classes already match it (`scheduledPeriods`).
 *          Each row also carries `semester` — its batch's semester label
 *          when the assignment was made (Step 55; null for older rows).
 *   POST — add one. 404 for an unknown teacher/course/batch, 400 for a
 *          section that doesn't fit the batch, 409 for a duplicate. Records
 *          the chosen batch's current semester.
 * PATCH/DELETE for one assignment live in ./[assignmentId]/route.ts, and
 * the bulk "fill" in ./fill/route.ts.
 *
 * Planning data only: nothing here touches sessions or takes part in the
 * conflict, capacity or section checks.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { checkAssignment, normaliseSection } from "@/lib/services/assignments";
import { assignmentSchema } from "@/lib/validation/assignment";

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (session?.user?.role !== "ADMIN") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ ok: false, error: "Invalid id" }, { status: 400 });
  }

  try {
    const db = getDb();
    const version = await db.routineVersion.findUnique({ where: { id } });
    if (!version) {
      return NextResponse.json({ ok: false, error: "Version not found" }, { status: 404 });
    }

    const [assignments, counts] = await Promise.all([
      db.teachingAssignment.findMany({
        where: { versionId: id },
        select: {
          id: true,
          section: true,
          semester: true,
          teacher: { select: { id: true, initials: true, name: true } },
          course: { select: { id: true, code: true, title: true, type: true } },
          batch: { select: { id: true, name: true, semester: true, sectionCount: true } },
        },
      }),
      // One query for every row's count. Every status counts, and a
      // two-period lab is two Session rows, so it counts 2.
      db.session.groupBy({
        by: ["teacherId", "courseId", "batchId", "section"],
        where: { versionId: id },
        _count: { _all: true },
      }),
    ]);

    // Keyed on the normalised section, so a stray "" or padded value in an
    // old row still lands on the same assignment as null / "Sec 1".
    const periodsByKey = new Map<string, number>();
    for (const c of counts) {
      const key = `${c.teacherId}|${c.courseId}|${c.batchId}|${normaliseSection(c.section) ?? ""}`;
      periodsByKey.set(key, (periodsByKey.get(key) ?? 0) + c._count._all);
    }

    const data = assignments
      .map((a) => ({
        ...a,
        scheduledPeriods:
          periodsByKey.get(`${a.teacher.id}|${a.course.id}|${a.batch.id}|${normaliseSection(a.section) ?? ""}`) ?? 0,
      }))
      .sort(
        (a, b) =>
          byName(a.teacher.initials, b.teacher.initials) ||
          byName(a.batch.name, b.batch.name) ||
          byName(a.course.code, b.course.code)
      );

    return NextResponse.json({ ok: true, data });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Failed to load assignments" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (session?.user?.role !== "ADMIN") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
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
    const version = await db.routineVersion.findUnique({ where: { id } });
    if (!version) {
      return NextResponse.json({ ok: false, error: "Version not found" }, { status: 404 });
    }

    const checked = await checkAssignment(id, parsed.data);
    if ("error" in checked) {
      return NextResponse.json({ ok: false, error: checked.error }, { status: checked.status });
    }

    const { teacherId, courseId, batchId, section } = parsed.data;
    const created = await db.teachingAssignment.create({
      data: {
        versionId: id,
        teacherId,
        courseId,
        batchId,
        section: normaliseSection(section),
        semester: checked.batch.semester,
      },
    });

    return NextResponse.json({ ok: true, data: created }, { status: 201 });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ ok: false, error: "Failed to create assignment" }, { status: 500 });
  }
}
