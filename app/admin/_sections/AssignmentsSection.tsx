"use client";

/**
 * Admin "Routine → Assignments" (Step 54) — which teacher takes which
 * course for which batch and section, per routine version. The department
 * decides this list at the start of a routine; the class dialog and the
 * Schedule tab's form then suggest each teacher's assigned courses.
 *
 * Planning data only: an assignment never blocks or changes a class, and
 * deleting one never touches the routine. All writes go through
 * /api/admin/versions/[id]/assignments.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { Card, CardHeader } from "@/app/components/ui/Card";
import { Button, LinkButton } from "@/app/components/ui/Button";
import { Table } from "@/app/components/ui/Table";
import { Message } from "@/app/components/ui/Message";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { Loading } from "@/app/components/ui/Loading";
import { courseOptionLabel } from "@/app/components/routine/RowBadges";
import type { AssignmentView } from "@/app/components/routine/useAssignments";
import { AssignmentPrintControls } from "@/app/components/assignments/AssignmentPrintControls";
import { sectionOptionsFor, sectionOptionLabel } from "@/lib/ui/sections";

type Course = { id: number; code: string; title: string; type: string };
type Teacher = { id: number; initials: string; name: string };
type Batch = { id: number; name: string; semester: string; sectionCount: number };
type RefData = { courses: Course[]; teachers: Teacher[]; batches: Batch[] };

type Version = { id: number; name: string; isPublished: boolean; sessionCount: number };

type FillResult = { created: number; skipped: number; invalid: number };

const emptyForm = { teacherId: "", courseId: "", batchId: "", section: "" };

const selectClass =
  "w-full border border-border bg-muted rounded-lg px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent transition";

function Select({
  label, required, value, onChange, children,
}: {
  label: string; required?: boolean; value: string;
  onChange: (v: string) => void; children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
        {label}{required && <span className="text-cancelled ml-0.5">*</span>}
      </label>
      <select id={id} required={required} value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>
        {children}
      </select>
    </div>
  );
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export default function AssignmentsSection() {
  const [ref, setRef] = useState<RefData | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [assignments, setAssignments] = useState<AssignmentView[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<{ type: "success" | "error"; msg: string } | null>(null);

  const [form, setForm] = useState(emptyForm);
  const [adding, setAdding] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const [copyFromId, setCopyFromId] = useState("");
  const [filling, setFilling] = useState<"own" | "copy" | null>(null);
  const [fillResult, setFillResult] = useState<FillResult | null>(null);

  const [teacherFilter, setTeacherFilter] = useState("");
  const [batchFilter, setBatchFilter] = useState("");

  function flash(type: "success" | "error", msg: string) {
    setStatus({ type, msg });
    setTimeout(() => setStatus(null), 3000);
  }

  async function loadRef() {
    const res = await fetch("/api/reference");
    const json = await res.json();
    if (json.ok) setRef(json.data);
  }

  // Same list and the same default as the Schedule tab: the published
  // version, else the newest.
  async function loadVersions() {
    const res = await fetch("/api/admin/versions");
    const json = await res.json();
    if (json.ok) {
      setVersions(json.data);
      setSelectedVersionId((current) => {
        if (current && json.data.some((v: Version) => String(v.id) === current)) return current;
        const published = json.data.find((v: Version) => v.isPublished);
        return String((published ?? json.data[0])?.id ?? "");
      });
    }
  }

  async function loadAssignments(versionId: string) {
    if (!versionId) {
      setAssignments([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/versions/${versionId}/assignments`);
      const json = await res.json();
      if (json.ok) setAssignments(json.data);
      else flash("error", json.error ?? "Failed to load assignments.");
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadRef(); loadVersions(); }, []);
  useEffect(() => {
    loadAssignments(selectedVersionId);
    setFillResult(null);
    setCopyFromId("");
    setTeacherFilter("");
    setBatchFilter("");
  }, [selectedVersionId]);

  const selectedVersion = versions.find((v) => String(v.id) === selectedVersionId) ?? null;
  const otherVersions = versions.filter((v) => String(v.id) !== selectedVersionId);

  const formSectionOptions = useMemo(
    () => sectionOptionsFor(ref?.batches.find((b) => String(b.id) === form.batchId)?.sectionCount ?? 1),
    [ref, form.batchId]
  );

  const field = (name: keyof typeof emptyForm, value: string) =>
    setForm((f) => {
      const next = { ...f, [name]: value };
      if (name === "batchId") {
        // Same rule as the class forms: a batch change clears a section the
        // new batch can't use.
        const nextOptions = sectionOptionsFor(ref?.batches.find((b) => String(b.id) === value)?.sectionCount ?? 1);
        if (!nextOptions.includes(next.section)) next.section = "";
      }
      return next;
    });

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedVersionId) return;
    setAdding(true);
    try {
      const res = await fetch(`/api/admin/versions/${selectedVersionId}/assignments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teacherId: Number(form.teacherId),
          courseId: Number(form.courseId),
          batchId: Number(form.batchId),
          section: form.section || null,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        flash("success", "Assignment added.");
        // Keep the teacher, so several courses for one teacher go in quickly.
        setForm((f) => ({ ...emptyForm, teacherId: f.teacherId }));
        await loadAssignments(selectedVersionId);
      } else {
        flash("error", json.error ?? "Failed to add assignment.");
      }
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setAdding(false);
    }
  }

  async function handleDelete(a: AssignmentView) {
    const section = a.section ? ` ${sectionOptionLabel(a.section)}` : "";
    if (!confirm(`Delete the assignment ${a.teacher.initials} — ${a.course.code} (${a.batch.name}${section})? Classes in the routine are not affected.`)) return;
    setDeleteId(a.id);
    try {
      const res = await fetch(`/api/admin/versions/${selectedVersionId}/assignments/${a.id}`, { method: "DELETE" });
      const json = await res.json();
      if (json.ok) {
        await loadAssignments(selectedVersionId);
      } else {
        flash("error", json.error ?? "Failed to delete assignment.");
      }
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setDeleteId(null);
    }
  }

  async function runFill(fromVersionId: number | null) {
    if (!selectedVersionId) return;
    setFilling(fromVersionId === null ? "own" : "copy");
    setFillResult(null);
    try {
      const res = await fetch(`/api/admin/versions/${selectedVersionId}/assignments/fill`, {
        method: "POST",
        ...(fromVersionId === null
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fromVersionId }) }),
      });
      const json = await res.json();
      if (json.ok) {
        setFillResult(json.data);
        await loadAssignments(selectedVersionId);
      } else {
        flash("error", json.error ?? "Failed to fill assignments.");
      }
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setFilling(null);
    }
  }

  function handleFillOwn() {
    if (!selectedVersion) return;
    if (!confirm(`Create an assignment for every teacher, course, batch and section in "${selectedVersion.name}"'s classes? Assignments already there are kept.`)) return;
    runFill(null);
  }

  // Filter options come from the assignments themselves, so the lists only
  // offer teachers and batches that have something to show.
  const filterTeachers = useMemo(() => {
    const seen = new Map<number, Teacher>();
    for (const a of assignments) seen.set(a.teacher.id, a.teacher);
    return [...seen.values()].sort((a, b) => byName(a.initials, b.initials));
  }, [assignments]);

  const filterBatches = useMemo(() => {
    const seen = new Map<number, AssignmentView["batch"]>();
    for (const a of assignments) seen.set(a.batch.id, a.batch);
    return [...seen.values()].sort((a, b) => byName(a.name, b.name));
  }, [assignments]);

  const filtered = assignments.filter(
    (a) =>
      (!teacherFilter || String(a.teacher.id) === teacherFilter) &&
      (!batchFilter || String(a.batch.id) === batchFilter)
  );

  // The API already sorts by teacher initials, then batch, then course.
  const groups = useMemo(() => {
    const map = new Map<number, { teacher: Teacher; rows: AssignmentView[] }>();
    for (const a of filtered) {
      if (!map.has(a.teacher.id)) map.set(a.teacher.id, { teacher: a.teacher, rows: [] });
      map.get(a.teacher.id)!.rows.push(a);
    }
    return [...map.values()];
  }, [filtered]);

  const notInRoutine = filtered.filter((a) => a.scheduledPeriods === 0).length;

  return (
    <>
      {/* Version selector + print */}
      <div className="print:hidden bg-card rounded-lg border border-border px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <label htmlFor="assignments-version" className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Version</label>
          <select
            id="assignments-version"
            value={selectedVersionId}
            onChange={(e) => setSelectedVersionId(e.target.value)}
            className="border border-border bg-muted rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent transition"
          >
            {versions.length === 0 && <option value="">No versions yet</option>}
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}{v.isPublished ? " (Published)" : ""}
              </option>
            ))}
          </select>
        </div>
        <AssignmentPrintControls
          versionName={selectedVersion?.name ?? ""}
          isDraft={!selectedVersion?.isPublished}
          assignments={assignments}
        />
      </div>

      {/* Add form */}
      <Card className="print:hidden">
        <CardHeader
          title="Add Assignment"
          description="Who teaches which course to which batch in this version. Suggestions only — any class can still be scheduled."
          accent
        />
        <form onSubmit={handleAdd} className="p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Select label="Teacher" required value={form.teacherId} onChange={(v) => field("teacherId", v)}>
              <option value="">Select teacher</option>
              {ref?.teachers.map((t) => <option key={t.id} value={t.id}>{t.initials} — {t.name}</option>)}
            </Select>

            <Select label="Course" required value={form.courseId} onChange={(v) => field("courseId", v)}>
              <option value="">Select course</option>
              <optgroup label="── Theory">
                {ref?.courses.filter((c) => c.type === "THEORY").map((c) => (
                  <option key={c.id} value={c.id}>{courseOptionLabel(c)}</option>
                ))}
              </optgroup>
              <optgroup label="── Lab">
                {ref?.courses.filter((c) => c.type === "LAB").map((c) => (
                  <option key={c.id} value={c.id}>{courseOptionLabel(c)}</option>
                ))}
              </optgroup>
            </Select>

            <Select label="Batch" required value={form.batchId} onChange={(v) => field("batchId", v)}>
              <option value="">Select batch</option>
              {ref?.batches.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.semester} sem</option>)}
            </Select>

            {formSectionOptions.length > 0 && (
              <Select label="Section" required value={form.section} onChange={(v) => field("section", v)}>
                <option value="">Select section</option>
                {formSectionOptions.map((value) => (
                  <option key={value} value={value}>{sectionOptionLabel(value)}</option>
                ))}
              </Select>
            )}
          </div>

          {status && <Message type={status.type}>{status.msg}</Message>}

          <div className="flex justify-end">
            <Button type="submit" loading={adding} disabled={!selectedVersionId}>
              {adding ? "Adding…" : "Add"}
            </Button>
          </div>
        </form>
      </Card>

      {/* Fill tools */}
      <Card className="print:hidden">
        <CardHeader title="Fill Tools" description="Start the list from existing classes instead of typing it in." />
        <div className="p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button
              type="button"
              variant="secondary"
              onClick={handleFillOwn}
              loading={filling === "own"}
              disabled={!selectedVersionId || filling !== null}
            >
              Fill from this version&apos;s classes
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={copyFromId}
                onChange={(e) => setCopyFromId(e.target.value)}
                aria-label="Version to copy assignments from"
                className="border border-border bg-muted rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Copy from version…</option>
                {otherVersions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
              <Button
                type="button"
                variant="secondary"
                onClick={() => runFill(Number(copyFromId))}
                loading={filling === "copy"}
                disabled={!copyFromId || filling !== null}
              >
                Copy
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Copying takes the other version&apos;s assignments, or its classes if it has none. Assignments already here are
            kept, and sections that no longer fit a batch are left out.
          </p>
          {fillResult && (
            <p className="text-sm font-semibold text-foreground font-data">
              Added {fillResult.created} · already there {fillResult.skipped} · not valid {fillResult.invalid}
            </p>
          )}
        </div>
      </Card>

      {/* List */}
      <Card>
        <CardHeader
          title={
            <>
              Assignments — {selectedVersion?.name ?? "—"}
              <span className="ml-2 text-sm font-normal text-slate">{assignments.length}</span>
            </>
          }
        />

        {loading ? (
          <Loading />
        ) : assignments.length === 0 ? (
          <EmptyState
            icon="📋"
            message="No assignments in this version yet. Add them one by one above, or use the Fill tools to start from a version's classes."
          />
        ) : (
          <>
            <div className="print:hidden px-6 py-4 border-b border-border flex flex-wrap items-end gap-4">
              <div className="w-full sm:w-56">
                <Select label="Teacher" value={teacherFilter} onChange={setTeacherFilter}>
                  <option value="">All teachers</option>
                  {filterTeachers.map((t) => <option key={t.id} value={t.id}>{t.initials} — {t.name}</option>)}
                </Select>
              </div>
              <div className="w-full sm:w-48">
                <Select label="Batch" value={batchFilter} onChange={setBatchFilter}>
                  <option value="">All batches</option>
                  {filterBatches.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.semester} sem</option>)}
                </Select>
              </div>
              {(teacherFilter || batchFilter) && (
                <LinkButton
                  tone="primary"
                  onClick={() => { setTeacherFilter(""); setBatchFilter(""); }}
                  className="print:hidden pb-3"
                >
                  Clear filters
                </LinkButton>
              )}
            </div>

            <p className="px-6 py-3 text-xs text-slate border-b border-border font-data">
              {filtered.length} {filtered.length === 1 ? "assignment" : "assignments"} · {groups.length}{" "}
              {groups.length === 1 ? "teacher" : "teachers"} · {notInRoutine} not in routine yet
            </p>

            {groups.length === 0 ? (
              <EmptyState icon="🔍" message="No assignments match these filters." />
            ) : (
              groups.map(({ teacher, rows }) => (
                // `isolate` keeps each table's z-20 header inside its own
                // group, so with many small tables on the page a header
                // passing under the sticky app bar can't paint over it.
                <div key={teacher.id} className="isolate border-b border-border last:border-b-0">
                  <h3 className="px-6 pt-4 pb-2 text-sm font-semibold text-foreground">
                    <span className="font-data">{teacher.initials}</span> — {teacher.name}
                    <span className="ml-2 text-xs font-normal text-slate">
                      {rows.length} {rows.length === 1 ? "assignment" : "assignments"}
                    </span>
                  </h3>
                  {/* Fixed widths so the columns line up from one teacher's table to the next. */}
                  <Table
                    headers={[
                      "Course",
                      { label: "Batch", className: "w-44" },
                      { label: "Section", className: "w-36" },
                      { label: "In routine", className: "w-48" },
                      { label: "", className: "w-24 print:hidden" },
                    ]}
                  >
                    {rows.map((a) => (
                      <tr key={a.id} className="hover:bg-muted/40 transition-colors group">
                        <td className="px-5 py-3 text-foreground">
                          <span className="font-data font-semibold">{a.course.code}</span>
                          <span className="text-muted-foreground"> — {a.course.title}</span>
                          {a.course.type === "LAB" && <span className="ml-1.5 text-xs text-slate">(Lab)</span>}
                        </td>
                        <td className="px-5 py-3 text-muted-foreground whitespace-nowrap">
                          <span className="font-data">{a.batch.name}</span> — {a.batch.semester} sem
                        </td>
                        <td className="px-5 py-3 text-muted-foreground whitespace-nowrap">
                          {a.section ? sectionOptionLabel(a.section) : "—"}
                        </td>
                        <td className="px-5 py-3 whitespace-nowrap">
                          {a.scheduledPeriods === 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-muted text-muted-foreground">
                              Not in routine yet
                            </span>
                          ) : (
                            <span className="text-muted-foreground font-data">
                              In routine: {a.scheduledPeriods} {a.scheduledPeriods === 1 ? "period" : "periods"}
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right whitespace-nowrap print:hidden">
                          <LinkButton
                            tone="danger"
                            muted
                            loading={deleteId === a.id}
                            onClick={() => handleDelete(a)}
                            className="print:hidden"
                          >
                            Delete
                          </LinkButton>
                        </td>
                      </tr>
                    ))}
                  </Table>
                </div>
              ))
            )}
          </>
        )}
      </Card>
    </>
  );
}
