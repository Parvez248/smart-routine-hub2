/**
 * Bulk-create a version's teaching assignments (Step 54, Step 55). Admin-only.
 *   POST {}                            — one assignment per distinct teacher +
 *                                        course + batch + section among this
 *                                        version's classes.
 *   POST { fromVersionId, batchMap? }  — copy that version's assignments, or,
 *                                        if it has none, the combinations of
 *                                        its classes. `batchMap` (from the
 *                                        copy preview, ./copy-preview) sends
 *                                        each source group to a batch or skips
 *                                        it; without it every row stays on its
 *                                        own batch, as in Step 54.
 * Returns { created, skipped, invalid, skippedNoTarget, sectionChanged } —
 * see fillAssignments for what each counts. Every new row records its
 * batch's current semester. Never touches sessions.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { fillAssignments } from "@/lib/services/assignments";
import { assignmentFillSchema } from "@/lib/validation/assignment";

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
    // "Fill from this version's classes" sends no body at all.
    const text = await req.text();
    const parsed = assignmentFillSchema.safeParse(text ? JSON.parse(text) : {});
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid input", details: z.flattenError(parsed.error) },
        { status: 400 }
      );
    }
    const fromVersionId = parsed.data.fromVersionId ?? null;
    const batchMap = parsed.data.batchMap;
    if (fromVersionId === id) {
      return NextResponse.json({ ok: false, error: "Choose a different version to copy from" }, { status: 400 });
    }

    const db = getDb();
    const targetIds = [...new Set(Object.values(batchMap ?? {}).filter((v): v is number => v !== null))];
    const [version, source, knownTargets] = await Promise.all([
      db.routineVersion.findUnique({ where: { id } }),
      fromVersionId ? db.routineVersion.findUnique({ where: { id: fromVersionId } }) : null,
      targetIds.length > 0 ? db.batch.count({ where: { id: { in: targetIds } } }) : 0,
    ]);
    if (!version) {
      return NextResponse.json({ ok: false, error: "Version not found" }, { status: 404 });
    }
    if (fromVersionId && !source) {
      return NextResponse.json({ ok: false, error: "Version to copy from not found" }, { status: 404 });
    }
    if (knownTargets !== targetIds.length) {
      return NextResponse.json({ ok: false, error: "Batch not found" }, { status: 404 });
    }

    const data = await fillAssignments(id, fromVersionId, fromVersionId ? batchMap : undefined);
    return NextResponse.json({ ok: true, data });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
    }
    console.error(error);
    return NextResponse.json({ ok: false, error: "Failed to fill assignments" }, { status: 500 });
  }
}
