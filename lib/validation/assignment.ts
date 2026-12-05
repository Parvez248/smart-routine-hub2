// Teaching assignments (Step 54, Step 55) — POST/PATCH
// /api/admin/versions/[id]/assignments[/[assignmentId]] and the "fill"
// action. Like createSessionSchema, `section` is plain text here: whether it
// fits the batch is decided by isValidSectionFor in the route, against the
// batch's own sectionCount, so the two never disagree.
import { z } from "zod";

export const assignmentSchema = z.object({
  teacherId: z.coerce.number().int().positive(),
  courseId: z.coerce.number().int().positive(),
  batchId: z.coerce.number().int().positive(),
  section: z.string().trim().max(20).optional().nullable(),
});

export type AssignmentInput = z.infer<typeof assignmentSchema>;

export const assignmentFillSchema = z.object({
  // Omitted: fill from this version's own classes. Set: copy that
  // version's assignments (or, if it has none, its classes).
  fromVersionId: z.coerce.number().int().positive().optional().nullable(),
  // Step 55 — which batch each source group goes to, from the copy
  // preview: source batch id ("27"), or a group's own key ("27:5th") when
  // one batch's rows form two groups → target batch id, or null to skip.
  // Omitted (an older client): every row stays on its own batch.
  batchMap: z
    .record(z.string().regex(/^\d+(:[^:]*)?$/), z.number().int().positive().nullable())
    .optional(),
});

// Step 55 — the read-only copy preview.
export const assignmentCopyPreviewSchema = z.object({
  fromVersionId: z.coerce.number().int().positive(),
});

export type AssignmentFillInput = z.infer<typeof assignmentFillSchema>;
