/**
 * Preview of "Copy from version…" (Step 55). Admin-only, read-only.
 *   POST { fromVersionId } — groups the other version's assignments (or, if
 *   it has none, its classes) by source batch + the semester they were made
 *   in, with the batch suggested for each group now — see planCopy. Also
 *   returns every batch, for the "To" dropdowns. Writes nothing: the copy
 *   itself is ./fill with the chosen batchMap.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { loadCopySource, planCopy } from "@/lib/services/assignments";
import { assignmentCopyPreviewSchema } from "@/lib/validation/assignment";

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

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
    const parsed = assignmentCopyPreviewSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid input", details: z.flattenError(parsed.error) },
        { status: 400 }
      );
    }
    const { fromVersionId } = parsed.data;
    if (fromVersionId === id) {
      return NextResponse.json({ ok: false, error: "Choose a different version to copy from" }, { status: 400 });
    }

    const db = getDb();
    const [version, source] = await Promise.all([
      db.routineVersion.findUnique({ where: { id } }),
      db.routineVersion.findUnique({ where: { id: fromVersionId } }),
    ]);
    if (!version) {
      return NextResponse.json({ ok: false, error: "Version not found" }, { status: 404 });
    }
    if (!source) {
      return NextResponse.json({ ok: false, error: "Version to copy from not found" }, { status: 404 });
    }

    const [rows, batches] = await Promise.all([
      loadCopySource(fromVersionId),
      db.batch.findMany({ select: { id: true, name: true, semester: true, sectionCount: true } }),
    ]);
    batches.sort((a, b) => byName(a.name, b.name));
    const { groups } = planCopy(rows, batches);

    return NextResponse.json({ ok: true, data: { groups, batches } });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
    }
    console.error(error);
    return NextResponse.json({ ok: false, error: "Failed to preview the copy" }, { status: 500 });
  }
}
