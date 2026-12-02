const paths = {
  comment:
    '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5a9.5 9.5 0 0 1 19 0Z"/><path d="M7 9h9M7 13h6"/>',
  edit: '<path d="M4 20l4-.8L20 7l-3-3L5 16l-1 4ZM14 7l3 3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  chevron: '<path d="m6 15 6-6 6 6"/>',
  power: '<path d="M12 2v10M6.3 5.3a9 9 0 1 0 11.4 0"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  spinner: '<path d="M21 12a9 9 0 1 1-6.2-8.56"/>',
};

export function icon(name: keyof typeof paths) {
  return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
