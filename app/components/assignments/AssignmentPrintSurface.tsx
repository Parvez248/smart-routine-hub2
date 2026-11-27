"use client";

// The print surface for the teaching-assignment list (Step 54).
//
// A copy of the exam print's proven pattern (components/exams/
// ExamPrintSurface.tsx), deliberately not shared with it, so neither can
// change the other's output:
//
//   * the document renders into a portal on <body>, and while printing
//     `body.assignment-printing` hides every other child of <body> with a
//     single rule — no app header, tabs, forms or buttons;
//   * the stylesheet (A4 portrait) is injected only while a print is in
//     flight and removed on `afterprint`, with a timed fail-safe, so none
//     of its rules are in effect for any other print;
//   * every rule is scoped to `assignment-printing` / `assignment-print-
//     portal`, never to the exam's names.
//
// The class routine's A4 landscape page exists only while the Schedule
// tab's RoutineMasthead is mounted, which it isn't on the Assignments tab.
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const ASSIGNMENT_PRINT_CSS = `
@page { size: A4 portrait; margin: 12mm; }

body.assignment-printing > *:not(.assignment-print-portal) { display: none !important; }
body.assignment-printing .assignment-print-portal { display: block !important; }

.assignment-print-portal {
  color: #000000;
  background: #ffffff;
  font-size: 10pt;
  line-height: 1.35;
}
.assignment-print-portal .assignment-group { margin-bottom: 12pt; }
.assignment-print-portal .assignment-group.new-page { break-before: page; }
.assignment-print-portal .assignment-group.new-page:first-of-type { break-before: auto; }
.assignment-print-portal table {
  border-collapse: collapse;
  width: 100%;
  font-variant-numeric: tabular-nums;
}
/* The column header repeats on every page; the group heading lives in the
   same <thead>, so it repeats too and can never be left alone at the
   bottom of a page, cut off from its first row. */
.assignment-print-portal thead { display: table-header-group; }
.assignment-print-portal tr { break-inside: avoid; }
.assignment-print-portal th,
.assignment-print-portal td {
  border: 0.6pt solid #000000;
  padding: 3pt 5pt;
  text-align: left;
  vertical-align: top;
}
.assignment-print-portal th { font-weight: 700; }
.assignment-print-portal thead tr.group-heading th {
  border: none;
  padding: 0 0 4pt;
  font-size: 10.5pt;
}
.assignment-print-portal .signatures {
  break-inside: avoid;
  display: flex;
  justify-content: space-between;
  gap: 40pt;
  margin-top: 48pt;
}
.assignment-print-portal .signatures > div {
  flex: 1;
  border-top: 0.8pt solid #000000;
  padding-top: 3pt;
  text-align: center;
  font-size: 9.5pt;
}
.assignment-print-portal .draft-mark {
  position: fixed;
  top: 42%;
  left: 0;
  right: 0;
  text-align: center;
  font-size: 68pt;
  font-weight: 800;
  letter-spacing: 0.12em;
  color: #000000;
  opacity: 0.08;
  transform: rotate(-24deg);
  pointer-events: none;
}
`;

/**
 * Renders `children` as the printed document and calls `window.print()`,
 * then tells the caller it's finished. `job` is a counter: give it a new
 * number to print again, and `null` once done.
 */
export function AssignmentPrintSurface({
  job,
  onDone,
  children,
}: {
  job: number | null;
  onDone: () => void;
  children: React.ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  if (hostRef.current === null && typeof document !== "undefined") {
    const host = document.createElement("div");
    host.className = "assignment-print-portal";
    // Never visible on screen; the print rule above turns it back on.
    host.style.display = "none";
    hostRef.current = host;
  }
  const host = hostRef.current;

  useEffect(() => {
    if (!host || job === null) return;

    // React has already rendered the document into `host` by the time this
    // effect runs, so it is complete the moment it joins the page.
    document.body.appendChild(host);
    document.body.classList.add("assignment-printing");

    const style = document.createElement("style");
    style.media = "print";
    style.textContent = ASSIGNMENT_PRINT_CSS;
    document.head.appendChild(style);

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onDoneRef.current();
    };

    window.addEventListener("afterprint", finish);
    const printTimer = window.setTimeout(() => window.print(), 80);
    // Not every browser fires `afterprint` (and a headless one never
    // prints at all), so the surface always tears itself down regardless.
    const failSafe = window.setTimeout(finish, 2500);

    return () => {
      window.clearTimeout(printTimer);
      window.clearTimeout(failSafe);
      window.removeEventListener("afterprint", finish);
      if (style.parentNode) style.parentNode.removeChild(style);
      document.body.classList.remove("assignment-printing");
      if (host.parentNode) host.parentNode.removeChild(host);
    };
  }, [host, job]);

  if (!host || job === null) return null;
  return createPortal(children, host);
}
