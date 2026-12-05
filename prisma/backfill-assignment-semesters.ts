import "dotenv/config";
import { getDb } from "../lib/db";

/**
 * Step 55 §1.2 — record the semester on teaching assignments made before
 * Step 55, which have `semester = null`.
 *
 * ⚠ CORRECT ONLY IF THE BATCHES HAVE NOT MOVED TO A NEW SEMESTER SINCE
 *   THOSE ASSIGNMENTS WERE MADE.
 *
 * It copies each row's batch's *current* semester label. That is the
 * semester the assignment was made in only while the batch is still in the
 * term the assignment belongs to. Once the batches have moved up, a row
 * filled this way would claim the wrong semester, and "Copy from version…"
 * would send it to the wrong batch — left null, it is merely copied to the
 * same batch and flagged "No semester recorded — please check".
 *
 *   npx tsx prisma/backfill-assignment-semesters.ts           # dry run
 *   npx tsx prisma/backfill-assignment-semesters.ts --apply   # write
 *
 * Dry run by default. Only `semester` is ever written, and only where it is
 * still null (the update re-checks that), so a row recorded by the app is
 * never overwritten. Batches are read, never changed. Re-running is safe.
 */
const APPLY = process.argv.includes("--apply");

async function main() {
  const db = getDb();

  console.log(
    `\n=== Assignment semesters — ${APPLY ? "APPLY MODE" : "DRY RUN (pass --apply to write)"} ===\n`
  );

  const rows = await db.teachingAssignment.findMany({
    where: { semester: null },
    select: {
      id: true,
      createdAt: true,
      version: { select: { id: true, name: true } },
      batch: { select: { id: true, name: true, semester: true } },
    },
  });

  if (rows.length === 0) {
    console.log("  Every assignment already records its semester. Nothing to do.\n");
    return;
  }

  type Group = { version: string; batch: string; semester: string; ids: number[]; first: Date; last: Date };
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const key = `${r.version.id}|${r.batch.id}`;
    const g = groups.get(key);
    if (g) {
      g.ids.push(r.id);
      if (r.createdAt < g.first) g.first = r.createdAt;
      if (r.createdAt > g.last) g.last = r.createdAt;
    } else {
      groups.set(key, {
        version: r.version.name,
        batch: r.batch.name,
        semester: r.batch.semester,
        ids: [r.id],
        first: r.createdAt,
        last: r.createdAt,
      });
    }
  }

  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const list = [...groups.values()].sort((a, b) => byName(a.version, b.version) || byName(a.batch, b.batch));

  const day = (d: Date) => d.toISOString().slice(0, 10);
  console.log(`  ${"Version".padEnd(16)} ${"Count".padStart(5)}   Batch → semester   (made)`);
  console.log(`  ${"-".repeat(16)} ${"-".repeat(5)}   ${"-".repeat(18)} ${"-".repeat(24)}`);
  for (const g of list) {
    const made = day(g.first) === day(g.last) ? day(g.first) : `${day(g.first)} – ${day(g.last)}`;
    console.log(
      `  ${g.version.padEnd(16)} ${String(g.ids.length).padStart(5)}   ${`${g.batch} → "${g.semester}"`.padEnd(18)} (${made})`
    );
  }
  console.log(`\n  rows to fill: ${rows.length}`);

  if (!APPLY) {
    console.log(
      "\n  Nothing was written. These labels are each batch's CURRENT semester — right only if\n" +
        "  the batches have not moved up since the assignments above were made. If so, re-run\n" +
        "  with --apply.\n"
    );
    return;
  }

  // One UPDATE per version+batch, all in one transaction; `semester: null`
  // in the WHERE keeps anything recorded meanwhile untouched.
  const results = await db.$transaction(
    list.map((g) =>
      db.teachingAssignment.updateMany({
        where: { id: { in: g.ids }, semester: null },
        data: { semester: g.semester },
      })
    )
  );
  const written = results.reduce((n, r) => n + r.count, 0);
  console.log(`\n  Done. ${written} rows now record their semester. Nothing else was touched.\n`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
