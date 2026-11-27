"use client";

// Step 54 — the teaching-assignment advice shared by SessionDialog and the
// Schedule tab's "Add New Session" form, so both behave the same way.
// Callers render these only when the version has assignments (`hasAny`);
// with none, the two forms look exactly as they did before.
//
// Advice only: every choice made here goes through the form's own field
// setter, and saving is never blocked.
import { sectionOptionLabel } from "@/lib/ui/sections";
import {
  assignmentsForClass,
  assignmentsForTeacher,
  isAssigned,
  type AssignmentFormFields,
  type AssignmentView,
} from "./useAssignments";

/** "CSE-301 · 27th · Sec 1" — the section part only for a sectioned batch. */
export function assignmentChipLabel(a: AssignmentView): string {
  return [a.course.code, a.batch.name, a.section ? sectionOptionLabel(a.section) : null].filter(Boolean).join(" · ");
}

/**
 * The chosen teacher's assigned courses as chips, under the Teacher field.
 * Narrowed to the chosen batch when there is one (e.g. the dialog was
 * opened from a grid cell). Clicking one fills course, batch and section.
 */
export function AssignedCourseChips({
  assignments,
  form,
  teacherInitials,
  onPick,
}: {
  assignments: AssignmentView[];
  form: AssignmentFormFields;
  teacherInitials: string;
  onPick: (a: AssignmentView) => void;
}) {
  if (!form.teacherId) return null;
  const chips = assignmentsForTeacher(assignments, form.teacherId, form.batchId);

  if (chips.length === 0) {
    // "for this batch" only when the teacher does have assignments, just
    // not for the batch already chosen — otherwise the line would be false.
    const hasOthers = assignmentsForTeacher(assignments, form.teacherId, "").length > 0;
    return (
      <p className="text-xs text-slate mt-1">
        No courses assigned to {teacherInitials}
        {hasOthers ? " for this batch" : ""} in this version.
      </p>
    );
  }

  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5">
      {chips.map((a) => {
        const selected =
          form.courseId === String(a.course.id) &&
          form.batchId === String(a.batch.id) &&
          form.section === (a.section ?? "");
        return (
          <button
            type="button"
            key={a.id}
            onClick={() => onPick(a)}
            title={a.course.title}
            aria-pressed={selected}
            className={`text-[11px] font-semibold font-data px-2.5 py-1 rounded-full border transition-colors ${
              selected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-primary/20 bg-primary/10 text-primary hover:bg-primary/15"
            }`}
          >
            {assignmentChipLabel(a)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Below the course/teacher/room row: the reverse hint ("Assigned teacher:
 * XYZ — use") when a course + batch is chosen without a teacher and exactly
 * one assignment fits, or the gentle note when the full choice isn't one of
 * the version's assignments.
 */
export function AssignmentAdvice({
  assignments,
  form,
  sectionRequired,
  onUseTeacher,
}: {
  assignments: AssignmentView[];
  form: AssignmentFormFields;
  sectionRequired: boolean;
  onUseTeacher: (teacherId: string) => void;
}) {
  const forClass = assignmentsForClass(assignments, form, sectionRequired);
  if (forClass === null) return null;

  if (!form.teacherId) {
    if (forClass.length !== 1) return null;
    const teacher = forClass[0].teacher;
    return (
      <button
        type="button"
        onClick={() => onUseTeacher(String(teacher.id))}
        title={teacher.name}
        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border border-primary/20 bg-primary/10 text-primary hover:bg-primary/15 transition-colors"
      >
        Assigned teacher: <span className="font-data">{teacher.initials}</span> — use
      </button>
    );
  }

  if (isAssigned(assignments, form)) return null;
  return <p className="text-xs text-slate">Not in this version&apos;s assignments — you can still save.</p>;
}
