// The printed teaching-assignment list (Step 54) — A4 portrait, either by
// teacher (each teacher's teaching load) or by batch (how a batch's courses
// are shared out). Plain markup and inline styles only: this renders inside
// AssignmentPrintSurface's portal, where the page's own screen styling
// doesn't apply, and it is black on white by construction — section and
// type are always printed as words, never shown by colour.
import { sectionOptionLabel } from "@/lib/ui/sections";
import type { AssignmentView } from "@/app/components/routine/useAssignments";

export type PrintLayout = "teacher" | "batch";

export type AssignmentPrintOptions = {
  layout: PrintLayout;
  /** "all", or the id of the one teacher / batch to print. */
  which: string;
  newPagePerGroup: boolean;
  showInRoutine: boolean;
  showSignatures: boolean;
};

type Group = { key: number; heading: string; rows: AssignmentView[] };

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function typeLabel(type: string): string {
  return type === "LAB" ? "Lab" : "Theory";
}

function sectionText(section: string | null): string {
  return section ? sectionOptionLabel(section) : "—";
}

/**
 * The semester an assignment is printed with (Step 55): the one remembered
 * when it was made, so an older version prints as it was taught; the
 * batch's current semester for rows that don't record one. The list API
 * sends `semester` alongside the AssignmentView fields.
 */
function semesterOf(a: AssignmentView): string {
  return (a as AssignmentView & { semester?: string | null }).semester ?? a.batch.semester;
}

/** Groups (and sorts) the rows the chosen layout prints. */
export function groupAssignments(assignments: AssignmentView[], options: AssignmentPrintOptions): Group[] {
  const groups = new Map<number, Group>();
  for (const a of assignments) {
    if (options.layout === "teacher") {
      if (options.which !== "all" && String(a.teacher.id) !== options.which) continue;
      if (!groups.has(a.teacher.id)) {
        groups.set(a.teacher.id, { key: a.teacher.id, heading: `${a.teacher.initials} — ${a.teacher.name}`, rows: [] });
      }
      groups.get(a.teacher.id)!.rows.push(a);
    } else {
      if (options.which !== "all" && String(a.batch.id) !== options.which) continue;
      if (!groups.has(a.batch.id)) {
        groups.set(a.batch.id, { key: a.batch.id, heading: a.batch.name, rows: [] });
      }
      groups.get(a.batch.id)!.rows.push(a);
    }
  }

  const list = [...groups.values()];
  if (options.layout === "teacher") {
    list.sort((x, y) => byName(x.rows[0].teacher.initials, y.rows[0].teacher.initials));
    for (const g of list) {
      g.rows.sort((a, b) => byName(a.batch.name, b.batch.name) || byName(a.course.code, b.course.code));
      g.heading = `${g.heading} · ${g.rows.length} ${g.rows.length === 1 ? "course" : "courses"}`;
    }
  } else {
    list.sort((x, y) => byName(x.rows[0].batch.name, y.rows[0].batch.name));
    for (const g of list) {
      g.rows.sort((a, b) => byName(a.course.code, b.course.code) || byName(a.section ?? "", b.section ?? ""));
      const semesters = [...new Set(g.rows.map(semesterOf))].sort(byName).join("/");
      g.heading = `${g.heading} — ${semesters} semester`;
    }
  }
  return list;
}

function GroupTable({ group, options }: { group: Group; options: AssignmentPrintOptions }) {
  const byTeacher = options.layout === "teacher";
  const columns = byTeacher
    ? ["#", "Course code", "Course title", "Type", "Batch", "Semester", "Section"]
    : ["#", "Course code", "Course title", "Type", "Section", "Teacher"];
  if (options.showInRoutine) columns.push("In routine (periods)");

  return (
    <table>
      <thead>
        <tr className="group-heading">
          <th colSpan={columns.length}>{group.heading}</th>
        </tr>
        <tr>
          {columns.map((c) => (
            <th key={c} style={c === "#" ? { width: "4%" } : undefined}>
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {group.rows.map((a, i) => (
          <tr key={a.id}>
            <td>{i + 1}</td>
            <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{a.course.code}</td>
            <td>{a.course.title}</td>
            <td>{typeLabel(a.course.type)}</td>
            {byTeacher ? (
              <>
                <td>{a.batch.name}</td>
                <td>{semesterOf(a)}</td>
                <td>{sectionText(a.section)}</td>
              </>
            ) : (
              <>
                <td>{sectionText(a.section)}</td>
                <td>
                  {a.teacher.initials} — {a.teacher.name}
                </td>
              </>
            )}
            {options.showInRoutine && <td>{a.scheduledPeriods}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AssignmentPrintDocument({
  versionName,
  isDraft,
  assignments,
  options,
  selectionLabel,
  printedAt,
}: {
  versionName: string;
  isDraft: boolean;
  assignments: AssignmentView[];
  options: AssignmentPrintOptions;
  /** e.g. "By teacher · All teachers". */
  selectionLabel: string;
  printedAt: string;
}) {
  const groups = groupAssignments(assignments, options);
  const rows = groups.flatMap((g) => g.rows);
  const teacherCount = new Set(rows.map((a) => a.teacher.id)).size;
  const batchCount = new Set(rows.map((a) => a.batch.id)).size;

  return (
    <>
      {/* A draft version is printable for checking, but must never be
          mistaken for the agreed list. `position: fixed` repeats it on
          every printed page. */}
      {isDraft && <div className="draft-mark">DRAFT</div>}

      <header style={{ textAlign: "center", marginBottom: "10pt" }}>
        <p style={{ fontSize: "12pt", fontWeight: 700, margin: 0 }}>
          Hamdard University Bangladesh · Department of CSE
        </p>
        <p style={{ fontSize: "12pt", fontWeight: 700, margin: "6pt 0 0" }}>Teaching Assignments — {versionName}</p>
        <p style={{ fontSize: "10pt", margin: "2pt 0 0" }}>{selectionLabel}</p>
        <p style={{ fontSize: "8.5pt", margin: "2pt 0 0" }}>Printed on {printedAt}</p>
        <p style={{ fontSize: "9.5pt", fontWeight: 600, margin: "8pt 0 0" }}>
          {rows.length} {rows.length === 1 ? "assignment" : "assignments"} · {teacherCount}{" "}
          {teacherCount === 1 ? "teacher" : "teachers"} · {batchCount} {batchCount === 1 ? "batch" : "batches"}
        </p>
      </header>

      {groups.length === 0 ? (
        <p style={{ fontSize: "11pt", textAlign: "center", marginTop: "40pt" }}>
          There are no assignments to print for this selection.
        </p>
      ) : (
        groups.map((group) => (
          <section key={group.key} className={`assignment-group${options.newPagePerGroup ? " new-page" : ""}`}>
            <GroupTable group={group} options={options} />
          </section>
        ))
      )}

      {options.showSignatures && (
        <div className="signatures">
          <div>Prepared by</div>
          <div>Head of the Department</div>
        </div>
      )}
    </>
  );
}
