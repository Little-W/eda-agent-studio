import React from "react";

const paths = {
  collapse: "M3 5h18v14H3zM15 5v14M8 9l3 3-3 3",
  input: "M12 4h8v16h-8M3 12h12m-5-5 5 5-5 5",
  output: "M12 4H4v16h8M9 12h12m-5-5 5 5-5 5",
  remove: "M6 6l12 12M6 18 18 6",
  team: "M2 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2 M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M16 4a3.5 3.5 0 0 1 0 6.5 M18 14a5 5 0 0 1 4 5v1",
  workflow: "M3 3h7v6H3z M14 15h7v6h-7z M6.5 9v6a3 3 0 0 0 3 3H14 M14 6h4v5",
  role: "M4 9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z M12 7V3h-2 M9 12v3m6-3v3M2 12v3m20-3v3",
  parent: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
  data: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6 M4 12a8 3 0 0 0 16 0",
  file: "M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4",
  other: "M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5",
  plus: "M5 12h14M12 5v14",
  undo: "M9 5 3 11l6 6M3 11h12a6 6 0 0 1 6 6v2",
  redo: "M15 5l6 6-6 6M21 11H9a6 6 0 0 0-6 6v2",
  clear: "m3 14 11-11 7 7-11 11H9zM7 10l7 7m-4 4h11",
  tidy: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  route: "M3 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 6h9a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h13m-4-4 4 4-4 4",
  save: "M4 3h13l4 4v14H3V3zM8 3v6h8V3M7 21v-8h10v8",
  start: "M6 4l14 8-14 8z",
  end: "M5 5h14v14H5z",
  pause: "M8 5v14m8-14v14",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2",
  instances: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M10 8l6 4-6 4z",
  task: "M4 4h16v16H4zM8 12l3 3 5-6",
  proxy: "M9 15l6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M14 17l-2 2a5 5 0 0 1-7-7l2-2",
};
const aliases = {
  agent: "role",
  roles: "role",
  flowTemplates: "workflow",
  group: "team",
  groups: "team",
  subgraph: "workflow",
  database: "data",
  databases: "data",
  resource: "file",
  files: "file",
  step: "task",
  tasks: "task",
  assetWorkflows: "workflow",
};
export function WorkbenchIcon({ name }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      strokeWidth="1.75"
      stroke="currentColor"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="paseo-icon"
    >
      <path d={paths[aliases[name] ?? name] ?? paths.other} />
    </svg>
  );
}
export function ToolLabel({ name, label }) {
  return (
    <>
      <WorkbenchIcon name={name} />
      <span className={"paseo-tool-label is-" + name}>{label}</span>
    </>
  );
}
export function cycleLibrary(event, key, tabs, select) {
  const index = tabs.findIndex((item) => item.key === key);
  const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[
    event.key
  ];
  if (target === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  const next = (target + tabs.length) % tabs.length;
  select(tabs[next].key);
  event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')[next]?.focus();
}
