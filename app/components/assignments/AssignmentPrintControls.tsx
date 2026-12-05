"use client";

// The Assignments tab's Print / Save as PDF button and its options dialog
// (Step 54), modelled on the exam "Print options". Prints the list the tab
// has already loaded — no extra request — through AssignmentPrintSurface,
// so it never mixes with the class routine or exam prints.
import { useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button, LinkButton } from "@/app/components/ui/Button";
import type { AssignmentView } from "@/app/components/routine/useAssignments";
import { AssignmentPrintSurface } from "./AssignmentPrintSurface";
import { AssignmentPrintDocument, type AssignmentPrintOptions, type PrintLayout } from "./AssignmentPrintDocument";

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

function Choice({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{label}</span>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={value === o.value}
            className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition-colors ${
              value === o.value
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-foreground">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-[var(--primary)]"
      />
      {label}
    </label>
  );
}

/** "27 Nov 2026, 05:40 PM" in Dhaka time — when the sheet was printed. */
function printedAtInDhaka(): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date());
}

export function AssignmentPrintControls({
  versionName,
  isDraft,
  assignments,
}: {
  versionName: string;
  isDraft: boolean;
  assignments: AssignmentView[];
}) {
  const [open, setOpen] = useState(false);
  const [job, setJob] = useState<number | null>(null);
  const [printedAt, setPrintedAt] = useState("");
  const [options, setOptions] = useState<AssignmentPrintOptions>({
    layout: "teacher",
    which: "all",
    newPagePerGroup: false,
    showInRoutine: false,
    showSignatures: true,
  });

  const teachers = useMemo(() => {
    const seen = new Map<number, AssignmentView["teacher"]>();
    for (const a of assignments) seen.set(a.teacher.id, a.teacher);
    return [...seen.values()].sort((a, b) => byName(a.initials, b.initials));
  }, [assignments]);

  // Labelled with the semester this version's assignments remember (Step
  // 55), not the batch's current one, so an older version's print reads as
  // it was taught; "5th/6th" if they differ. Rows without one fall back to
  // the batch's current semester.
  const batches = useMemo(() => {
    const seen = new Map<number, { id: number; name: string; semesters: Set<string> }>();
    for (const a of assignments) {
      if (!seen.has(a.batch.id)) seen.set(a.batch.id, { id: a.batch.id, name: a.batch.name, semesters: new Set() });
      seen
        .get(a.batch.id)!
        .semesters.add((a as AssignmentView & { semester?: string | null }).semester ?? a.batch.semester);
    }
    return [...seen.values()]
      .map((b) => ({ id: b.id, name: b.name, semester: [...b.semesters].sort(byName).join("/") }))
      .sort((a, b) => byName(a.name, b.name));
  }, [assignments]);

  const set = <K extends keyof AssignmentPrintOptions>(key: K, value: AssignmentPrintOptions[K]) =>
    setOptions((o) => ({ ...o, [key]: value }));

  const byTeacher = options.layout === "teacher";
  const whichList = byTeacher
    ? teachers.map((t) => ({ value: String(t.id), label: `${t.initials} — ${t.name}` }))
    : batches.map((b) => ({ value: String(b.id), label: `${b.name} — ${b.semester} sem` }));
  // A choice left over from the other layout (or a deleted row) prints "All".
  const which = options.which === "all" || whichList.some((o) => o.value === options.which) ? options.which : "all";

  const selectionLabel = [
    byTeacher ? "By teacher" : "By batch",
    which === "all"
      ? byTeacher ? "All teachers" : "All batches"
      : whichList.find((o) => o.value === which)?.label ?? "",
  ].join(" · ");

  function startPrint() {
    setOpen(false);
    setPrintedAt(printedAtInDhaka());
    // A new number each time, so printing twice in a row re-renders and
    // re-prints rather than doing nothing the second time.
    setJob(Date.now());
  }

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => setOpen(true)}
        disabled={assignments.length === 0}
        className="gap-1.5 print:hidden"
      >
        <Printer className="size-3.5" aria-hidden="true" />
        Print / Save as PDF
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Print options</DialogTitle>
            <DialogDescription>
              Choose what to print, then use your browser&apos;s Print dialog → Save as PDF.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <Choice
              label="Layout"
              value={options.layout}
              onChange={(v) => setOptions((o) => ({ ...o, layout: v as PrintLayout, which: "all" }))}
              options={[
                { value: "teacher", label: "By teacher (teaching load)" },
                { value: "batch", label: "By batch (course distribution)" },
              ]}
            />

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="assignment-print-which"
                className="text-xs font-semibold text-muted-foreground uppercase tracking-wide"
              >
                Which
              </label>
              <select
                id="assignment-print-which"
                value={which}
                onChange={(e) => set("which", e.target.value)}
                className="w-full border border-border bg-muted rounded-lg px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="all">{byTeacher ? "All teachers" : "All batches"}</option>
                {whichList.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-2">
              <Toggle
                label={byTeacher ? "New page for each teacher" : "New page for each batch"}
                checked={options.newPagePerGroup}
                onChange={(v) => set("newPagePerGroup", v)}
              />
              <Toggle
                label="Show “In routine” column"
                checked={options.showInRoutine}
                onChange={(v) => set("showInRoutine", v)}
              />
              <Toggle
                label="Signature lines at the end"
                checked={options.showSignatures}
                onChange={(v) => set("showSignatures", v)}
              />
            </div>
          </div>

          <div className="flex justify-end gap-4 pt-2">
            <LinkButton type="button" tone="neutral" onClick={() => setOpen(false)}>
              Cancel
            </LinkButton>
            <Button type="button" onClick={startPrint}>
              Print
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AssignmentPrintSurface job={job} onDone={() => setJob(null)}>
        <AssignmentPrintDocument
          versionName={versionName}
          isDraft={isDraft}
          assignments={assignments}
          options={{ ...options, which }}
          selectionLabel={selectionLabel}
          printedAt={printedAt}
        />
      </AssignmentPrintSurface>
    </>
  );
}
