/** The line between two rows of a section. It starts beside the section's own line, so they never add up. */
export const SECTION_SEPARATOR_CLASS_NAME =
  "relative pt-px before:pointer-events-none before:absolute before:start-2.5 before:end-0 before:top-0 before:border-t before:border-sidebar-border";

/** A row's piece of the line that runs from a section's arrow to its last row. */
export function SidebarSectionLine() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 start-2.25 z-10 border-s border-sidebar-border"
    />
  );
}
