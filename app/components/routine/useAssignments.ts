"use client";

// Step 54 — a version's teaching assignments, for the advice shown while
// adding or editing a class (SessionDialog and the Schedule tab's "Add New
// Session" form). Advice only: nothing here changes what is sent to
// /api/sessions, and any failure just means "no assignments", so the
// dialog behaves exactly as it did before this step.
import { useEffect, useState } from "react";

export type AssignmentView = {
  id: number;
  section: string | null;
  teacher: { id: number; initials: string; name: string };
  course: { id: number; code: string; title: string; type: string };
  batch: { id: number; name: string; semester: string; sectionCount: number };
  /** This version's Session rows with the same teacher/course/batch/section. */
  scheduledPeriods: number;
};

export function useAssignments(versionId: number | null): { assignments: AssignmentView[]; hasAny: boolean } {
  // Remembers which version the list belongs to, so switching version never
  // shows the previous version's assignments while the new ones load.
  const [loaded, setLoaded] = useState<{ versionId: number; assignments: AssignmentView[] } | null>(null);

  useEffect(() => {
    if (!versionId) return;
    let cancelled = false;
    fetch(`/api/admin/versions/${versionId}/assignments`)
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled) setLoaded({ versionId, assignments: json.ok && Array.isArray(json.data) ? json.data : [] });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ versionId, assignments: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [versionId]);

  const assignments = versionId && loaded?.versionId === versionId ? loaded.assignments : [];
  return { assignments, hasAny: assignments.length > 0 };
}

/** The four class fields an assignment is matched on, as the forms hold them (strings, "" = unset). */
export type AssignmentFormFields = { teacherId: string; courseId: string; batchId: string; section: string };

/** A chosen teacher's assignments, narrowed to the chosen batch when there is one. */
export function assignmentsForTeacher(
  assignments: AssignmentView[],
  teacherId: string,
  batchId: string
): AssignmentView[] {
  if (!teacherId) return [];
  return assignments.filter(
    (a) => String(a.teacher.id) === teacherId && (!batchId || String(a.batch.id) === batchId)
  );
}

/** The distinct courses among `assignments`, for the course dropdown's "Assigned to" group. */
export function assignedCourses(assignments: AssignmentView[]): AssignmentView["course"][] {
  const seen = new Map<number, AssignmentView["course"]>();
  for (const a of assignments) seen.set(a.course.id, a.course);
  return [...seen.values()].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

function sameSection(a: AssignmentView, section: string): boolean {
  return (a.section ?? "") === section.trim();
}

/**
 * Assignments for the chosen course + batch (+ section), whoever teaches
 * them — what the "Assigned teacher" hint offers. `null` while the choice
 * is still incomplete (a sectioned batch also needs its section).
 */
export function assignmentsForClass(
  assignments: AssignmentView[],
  form: AssignmentFormFields,
  sectionRequired: boolean
): AssignmentView[] | null {
  if (!form.courseId || !form.batchId || (sectionRequired && !form.section)) return null;
  return assignments.filter(
    (a) => String(a.course.id) === form.courseId && String(a.batch.id) === form.batchId && sameSection(a, form.section)
  );
}

/** True when the full teacher + course + batch + section choice is one of the assignments. */
export function isAssigned(assignments: AssignmentView[], form: AssignmentFormFields): boolean {
  return assignments.some(
    (a) =>
      String(a.teacher.id) === form.teacherId &&
      String(a.course.id) === form.courseId &&
      String(a.batch.id) === form.batchId &&
      sameSection(a, form.section)
  );
}
