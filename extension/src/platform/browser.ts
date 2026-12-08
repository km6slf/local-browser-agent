// T012: the only place Chrome/Edge differences live (constitution VI).
export function isEdge(): boolean {
  return typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent);
}

/** Toolbar icon (and the _execute_action shortcut) opens the side panel in both browsers. */
export async function enablePanelOnActionClick(): Promise<void> {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}
