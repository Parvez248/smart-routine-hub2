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
 *
 * Step 55 — each assignment remembers its batch's semester when it was
 * made, and is shown with that semester. "Copy from version…" first shows
 * a preview mapping each source batch to the batch in the same semester
 * now (batches move up, courses don't), which the admin can change before
 * anything is written. Every row can be edited in place.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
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

/** The list API's row, plus the semester remembered when it was made (Step 55; null for older rows). */
type AssignmentRow = AssignmentView & { semester: string | null };

type SectionChange = {
  teacher: string; course: string; fromBatch: string; toBatch: string;
  fromSection: string | null; toSection: string | null;
};
type FillResult = {
  created: number; skipped: number; invalid: number;
  skippedNoTarget: number; sectionChanged: SectionChange[];
  /** True for "Copy from version…", false for "Fill from this version's classes". */
  copied: boolean;
};

type CopyReason = "semester" | "no-semester-recorded" | "no-batch-in-semester" | "several-batches-in-semester";
type CopyGroup = {
  key: string; sourceBatchId: number; sourceBatchName: string; semesterThen: string | null;
  count: number; suggestedTargetId: number | null; reason: CopyReason;
};
type CopyPreview = { fromVersionId: number; fromVersionName: string; groups: CopyGroup[]; batches: Batch[] };

/** What the copy preview's Note column says about a group's suggestion. */
function copyNote(group: CopyGroup): string {
  switch (group.reason) {
    case "semester":
      return "Same semester now";
    case "no-batch-in-semester":
      return `No batch is in the ${group.semesterThen} semester now`;
    case "several-batches-in-semester":
      return `More than one batch is in the ${group.semesterThen} semester now — choose one`;
    case "no-semester-recorded":
      return "No semester recorded — same batch kept, please check";
  }
}

/** "27th Sec 1", or "28th (no sections)" — one side of a section change. */
function batchSectionText(batch: string, section: string | null): string {
  return section ? `${batch} ${sectionOptionLabel(section)}` : `${batch} (no sections)`;
}

/** The semester an assignment is shown with: the one remembered when it was made, else the batch's current one. */
const semesterOf = (a: AssignmentRow) => a.semester ?? a.batch.semester;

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
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<{ type: "success" | "error"; msg: string } | null>(null);

  const [form, setForm] = useState(emptyForm);
  const [adding, setAdding] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const [copyFromId, setCopyFromId] = useState("");
  const [filling, setFilling] = useState<"own" | "copy" | null>(null);
  const [fillResult, setFillResult] = useState<FillResult | null>(null);

  // Copy preview (Step 55): `copyTargets` maps each group's key to the
  // chosen batch id, or "" for Skip.
  const [previewing, setPreviewing] = useState(false);
  const [copyPreview, setCopyPreview] = useState<CopyPreview | null>(null);
  const [copyTargets, setCopyTargets] = useState<Record<string, string>>({});

  // Edit dialog (Step 55).
  const [editing, setEditing] = useState<AssignmentRow | null>(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);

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

  // Only the latest request may fill the list: switching version while the
  // previous version's list is still loading must never let that older
  // answer land last and show (and offer to edit) the wrong version's rows.
  const loadSeq = useRef(0);

  async function loadAssignments(versionId: string) {
    const seq = ++loadSeq.current;
    if (!versionId) {
      setAssignments([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/versions/${versionId}/assignments`);
      const json = await res.json();
      if (seq !== loadSeq.current) return;
      if (json.ok) setAssignments(json.data);
      else flash("error", json.error ?? "Failed to load assignments.");
    } catch {
      if (seq === loadSeq.current) flash("error", "Network error. Please try again.");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }

  useEffect(() => { loadRef(); loadVersions(); }, []);
  useEffect(() => {
    loadAssignments(selectedVersionId);
    setFillResult(null);
    setCopyPreview(null);
    setEditing(null);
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

  const editSectionOptions = useMemo(
    () => sectionOptionsFor(ref?.batches.find((b) => String(b.id) === editForm.batchId)?.sectionCount ?? 1),
    [ref, editForm.batchId]
  );

  function withField(f: typeof emptyForm, name: keyof typeof emptyForm, value: string) {
    const next = { ...f, [name]: value };
    if (name === "batchId") {
      // Same rule as the class forms: a batch change clears a section the
      // new batch can't use.
      const nextOptions = sectionOptionsFor(ref?.batches.find((b) => String(b.id) === value)?.sectionCount ?? 1);
      if (!nextOptions.includes(next.section)) next.section = "";
    }
    return next;
  }

  const field = (name: keyof typeof emptyForm, value: string) => setForm((f) => withField(f, name, value));
  const editField = (name: keyof typeof emptyForm, value: string) => setEditForm((f) => withField(f, name, value));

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

  async function handleDelete(a: AssignmentRow) {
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

  function openEdit(a: AssignmentRow) {
    setEditForm({
      teacherId: String(a.teacher.id),
      courseId: String(a.course.id),
      batchId: String(a.batch.id),
      section: a.section ?? "",
    });
    setEditing(a);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || !selectedVersionId) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/versions/${selectedVersionId}/assignments/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teacherId: Number(editForm.teacherId),
          courseId: Number(editForm.courseId),
          batchId: Number(editForm.batchId),
          section: editForm.section || null,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        flash("success", "Assignment updated.");
        setEditing(null);
        await loadAssignments(selectedVersionId);
      } else {
        // The dialog stays open, so the choice can be corrected.
        flash("error", json.error ?? "Failed to update assignment.");
      }
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  /** Runs a fill; true when it succeeded. */
  async function runFill(
    fromVersionId: number | null,
    batchMap?: Record<string, number | null>
  ): Promise<boolean> {
    if (!selectedVersionId) return false;
    setFilling(fromVersionId === null ? "own" : "copy");
    setFillResult(null);
    try {
      const res = await fetch(`/api/admin/versions/${selectedVersionId}/assignments/fill`, {
        method: "POST",
        ...(fromVersionId === null
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fromVersionId, batchMap }) }),
      });
      const json = await res.json();
      if (json.ok) {
        setFillResult({ ...json.data, copied: fromVersionId !== null });
        await loadAssignments(selectedVersionId);
        return true;
      }
      flash("error", json.error ?? "Failed to fill assignments.");
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setFilling(null);
    }
    return false;
  }

  // "Copy" no longer writes anything: it asks for the batch mapping first.
  async function openCopyPreview() {
    if (!selectedVersionId || !copyFromId) return;
    const fromVersionId = Number(copyFromId);
    setPreviewing(true);
    setFillResult(null);
    try {
      const res = await fetch(`/api/admin/versions/${selectedVersionId}/assignments/copy-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromVersionId }),
      });
      const json = await res.json();
      if (json.ok) {
        const groups: CopyGroup[] = json.data.groups;
        setCopyTargets(
          Object.fromEntries(groups.map((g) => [g.key, g.suggestedTargetId === null ? "" : String(g.suggestedTargetId)]))
        );
        setCopyPreview({
          fromVersionId,
          fromVersionName: versions.find((v) => v.id === fromVersionId)?.name ?? "",
          groups,
          batches: json.data.batches,
        });
      } else {
        flash("error", json.error ?? "Failed to preview the copy.");
      }
    } catch {
      flash("error", "Network error. Please try again.");
    } finally {
      setPreviewing(false);
    }
  }

  const copyCount = copyPreview
    ? copyPreview.groups.reduce((n, g) => n + (copyTargets[g.key] ? g.count : 0), 0)
    : 0;

  async function confirmCopy() {
    if (!copyPreview) return;
    // A batch whose rows all form one group is sent by its id, as the API
    // documents. A batch whose rows were made in different semesters forms
    // several groups, so each of those is sent by its own key.
    const groupsOfBatch = new Map<number, number>();
    for (const g of copyPreview.groups) groupsOfBatch.set(g.sourceBatchId, (groupsOfBatch.get(g.sourceBatchId) ?? 0) + 1);
    const batchMap = Object.fromEntries(
      copyPreview.groups.map((g) => [
        groupsOfBatch.get(g.sourceBatchId) === 1 ? String(g.sourceBatchId) : g.key,
        copyTargets[g.key] ? Number(copyTargets[g.key]) : null,
      ])
    );
    if (await runFill(copyPreview.fromVersionId, batchMap)) setCopyPreview(null);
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

  // Labelled with the semester the assignments remember (Step 55), so a
  // past version still reads as it was taught; "5th/6th" if they differ.
  const filterBatches = useMemo(() => {
    const seen = new Map<number, { id: number; name: string; semesters: Set<string> }>();
    for (const a of assignments) {
      if (!seen.has(a.batch.id)) seen.set(a.batch.id, { id: a.batch.id, name: a.batch.name, semesters: new Set() });
      seen.get(a.batch.id)!.semesters.add(semesterOf(a));
    }
    return [...seen.values()]
      .map((b) => ({ id: b.id, name: b.name, semester: [...b.semesters].sort(byName).join("/") }))
      .sort((a, b) => byName(a.name, b.name));
  }, [assignments]);

  const filtered = assignments.filter(
    (a) =>
      (!teacherFilter || String(a.teacher.id) === teacherFilter) &&
      (!batchFilter || String(a.batch.id) === batchFilter)
  );

  // The API already sorts by teacher initials, then batch, then course.
  const groups = useMemo(() => {
    const map = new Map<number, { teacher: Teacher; rows: AssignmentRow[] }>();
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
                onClick={openCopyPreview}
                loading={previewing}
                disabled={!copyFromId || filling !== null || previewing}
              >
                Copy
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Copying takes the other version&apos;s assignments, or its classes if it has none, and shows which batch each
            group will go to before anything is added. Assignments already here are kept, and sections that no longer fit
            a batch are left out.
          </p>
          <p className="text-xs text-muted-foreground">
            Fill a version before the batches move to the next semester, so each assignment remembers the semester it was
            made in.
          </p>
          {fillResult && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-semibold text-foreground font-data">
                Added {fillResult.created} · already there {fillResult.skipped} · not valid {fillResult.invalid}
                {fillResult.copied && <> · skipped (no batch) {fillResult.skippedNoTarget}</>}
              </p>
              {fillResult.sectionChanged.length > 0 && (
                <div className="text-sm">
                  <p className="font-semibold text-moved">Sections changed — please check</p>
                  <ul className="mt-1 flex flex-col gap-0.5 text-muted-foreground font-data">
                    {fillResult.sectionChanged.map((c, i) => (
                      <li key={i}>
                        {c.teacher} · {c.course} · {batchSectionText(c.fromBatch, c.fromSection)} →{" "}
                        {batchSectionText(c.toBatch, c.toSection)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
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
                      { label: "", className: "w-32 print:hidden" },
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
                          <span className="font-data">{a.batch.name}</span> — {semesterOf(a)} sem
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
                          <LinkButton tone="primary" muted onClick={() => openEdit(a)} className="print:hidden mr-4">
                            Edit
                          </LinkButton>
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

      {/* Copy preview (Step 55) — nothing is written until "Copy N assignments". */}
      <Dialog open={copyPreview !== null} onOpenChange={(open) => { if (!open && filling === null) setCopyPreview(null); }}>
        <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
          {copyPreview && (
            <>
              <DialogHeader>
                <DialogTitle>Copy assignments from {copyPreview.fromVersionName}</DialogTitle>
                <DialogDescription>
                  Courses stay in their semester while batches move up. Each group goes to the batch that is in the same
                  semester now — change any you need.
                </DialogDescription>
              </DialogHeader>

              {copyPreview.groups.length === 0 ? (
                <p className="text-sm text-muted-foreground">{copyPreview.fromVersionName} has no assignments or classes to copy.</p>
              ) : (
                <div className="isolate -mx-4 border-y border-border">
                  <Table
                    headers={[
                      "From (batch — semester then)",
                      { label: "Assignments", className: "w-28" },
                      { label: "To", className: "w-48" },
                      "Note",
                    ]}
                  >
                    {copyPreview.groups.map((g) => {
                      const target = copyTargets[g.key] ?? "";
                      const changed = target !== (g.suggestedTargetId === null ? "" : String(g.suggestedTargetId));
                      return (
                        <tr key={g.key} className="align-top">
                          <td className="px-5 py-3 text-foreground whitespace-nowrap">
                            <span className="font-data">{g.sourceBatchName}</span> —{" "}
                            {g.semesterThen ? `${g.semesterThen} sem` : <span className="text-muted-foreground">(not recorded)</span>}
                          </td>
                          <td className="px-5 py-3 font-data text-foreground">{g.count}</td>
                          <td className="px-5 py-2">
                            <select
                              value={target}
                              onChange={(e) => setCopyTargets((t) => ({ ...t, [g.key]: e.target.value }))}
                              aria-label={`Copy ${g.sourceBatchName}'s assignments to`}
                              className="w-full border border-border bg-muted rounded-lg px-2 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                            >
                              <option value="">Skip</option>
                              {copyPreview.batches.map((b) => (
                                <option key={b.id} value={b.id}>{b.name} — {b.semester} sem</option>
                              ))}
                            </select>
                          </td>
                          <td className={`px-5 py-3 text-xs ${g.reason === "semester" ? "text-muted-foreground" : "text-moved"}`}>
                            {copyNote(g)}
                            {changed && <span className="block text-muted-foreground">Changed by you</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
                </div>
              )}

              <div className="flex justify-end items-center gap-3">
                <LinkButton type="button" tone="neutral" onClick={() => setCopyPreview(null)} disabled={filling !== null}>
                  Cancel
                </LinkButton>
                <Button type="button" onClick={confirmCopy} loading={filling === "copy"} disabled={copyCount === 0}>
                  Copy {copyCount} {copyCount === 1 ? "assignment" : "assignments"}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit one assignment (Step 55). */}
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open && !saving) setEditing(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit assignment</DialogTitle>
            <DialogDescription>Classes in the routine are not affected.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveEdit} className="flex flex-col gap-4">
            <Select label="Teacher" required value={editForm.teacherId} onChange={(v) => editField("teacherId", v)}>
              <option value="">Select teacher</option>
              {ref?.teachers.map((t) => <option key={t.id} value={t.id}>{t.initials} — {t.name}</option>)}
            </Select>

            <Select label="Course" required value={editForm.courseId} onChange={(v) => editField("courseId", v)}>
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

            <Select label="Batch" required value={editForm.batchId} onChange={(v) => editField("batchId", v)}>
              <option value="">Select batch</option>
              {ref?.batches.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.semester} sem</option>)}
            </Select>

            {editSectionOptions.length > 0 && (
              <Select label="Section" required value={editForm.section} onChange={(v) => editField("section", v)}>
                <option value="">Select section</option>
                {editSectionOptions.map((value) => (
                  <option key={value} value={value}>{sectionOptionLabel(value)}</option>
                ))}
              </Select>
            )}

            <div className="flex justify-end items-center gap-3 pt-2">
              <LinkButton type="button" tone="neutral" onClick={() => setEditing(null)} disabled={saving}>
                Cancel
              </LinkButton>
              <Button type="submit" loading={saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
