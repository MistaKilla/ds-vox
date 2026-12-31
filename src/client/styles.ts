/**
 * Scoped stylesheet text for ds-vox browser components.
 *
 * Every color, border, and radius comes from the host theme's `--dsw-*` tokens.
 * Components render this text in a React-owned <style> element, so unmounting a
 * page removes its rules; nothing is appended to the document outside React.
 */
export const STYLES = `
.dsv-root { display: grid; gap: 12px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.dsv-root *, .dsv-root *::before, .dsv-root *::after { box-sizing: border-box; }
.dsv-root p { margin: 0; }
.dsv-settings { display: grid; gap: 12px; }
.dsv-card { display: grid; gap: 12px; padding: 14px; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 10px; min-width: 0; }
.dsv-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.dsv-card-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 20px; color: var(--dsw-alias-label-primary); }
.dsv-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.dsv-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-tertiary); }
.dsv-dot[data-tone="ready"] { background: var(--dsw-alias-state-success-primary); }
.dsv-dot[data-tone="warn"] { background: var(--dsw-alias-state-warn-primary); }
.dsv-dot[data-tone="error"] { background: var(--dsw-alias-state-error-primary); }
.dsv-row { display: grid; grid-template-columns: 132px minmax(0, 420px); align-items: start; justify-content: start; gap: 6px 12px; }
.dsv-label { padding-top: 5px; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.dsv-control { display: grid; gap: 4px; min-width: 0; }
.dsv-input, .dsv-select { width: 100%; height: 30px; min-width: 0; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; }
.dsv-select { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.dsv-select option { background-color: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.dsv-input::placeholder { color: var(--dsw-alias-label-tertiary); }
.dsv-input:disabled, .dsv-select:disabled { opacity: 0.5; cursor: default; }
.dsv-input:focus-visible, .dsv-select:focus-visible, .dsv-btn:focus-visible, .dsv-icon-btn:focus-visible, .dsv-check input:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dsv-check { display: inline-flex; align-items: center; gap: 8px; min-height: 30px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.dsv-check input { width: 16px; height: 16px; margin: 0; accent-color: var(--dsw-alias-state-business-primary); }
.dsv-check input:disabled { cursor: default; opacity: 0.5; }
.dsv-check input:disabled + span { opacity: 0.6; }
.dsv-hint { font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.dsv-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsv-btn { display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 10px; border: none; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; white-space: nowrap; }
.dsv-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dsv-btn:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.dsv-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.dsv-btn-primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.dsv-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dsv-btn-outline { box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3); }
.dsv-btn-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dsv-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.dsv-msg { font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
.dsv-msg[data-tone="error"], .dsv-error { color: var(--dsw-alias-state-error-primary); }
.dsv-msg[data-tone="ok"] { color: var(--dsw-alias-state-success-primary); }
.dsv-warn { padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 17px; }
.dsv-error-block { display: grid; gap: 8px; justify-items: start; }
.dsv-token-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.dsv-token-line .dsv-input { flex: 1 1 150px; width: auto; }
.dsv-token-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
@media (max-width: 560px) {
  .dsv-row { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .dsv-label { padding-top: 0; }
}

/* Composer microphone activity. */
.dsv-trigger-anchor { display: inline-flex; flex: none; }
.dsv-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: none; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; flex: none; }
.dsv-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dsv-icon-btn:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.dsv-icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.dsv-icon-btn svg { display: block; flex: none; }
.dsv-record-row { box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; min-height: 30px; }
.dsv-record-row *, .dsv-record-row *::before, .dsv-record-row *::after { box-sizing: border-box; }
.dsv-record-round { border-radius: 50%; background: var(--dsw-specific-selector, var(--dsw-alias-interactive-bg-hover)); }
.dsv-record-round:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid); }
.dsv-record-status { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow: hidden; }
.dsv-record-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsv-record-time { flex: none; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary); }
.dsv-bars { display: inline-flex; align-items: center; gap: 2px; height: 20px; flex: none; }
.dsv-bar { width: 3px; border-radius: 1px; background: var(--dsw-alias-border-l4, var(--dsw-alias-border-l2)); transition: background-color 100ms ease; }
.dsv-bar:nth-child(1) { height: 4px; }
.dsv-bar:nth-child(2) { height: 7px; }
.dsv-bar:nth-child(3) { height: 10px; }
.dsv-bar:nth-child(4) { height: 13px; }
.dsv-bar:nth-child(5) { height: 16px; }
.dsv-bar[data-active="true"] { background: var(--dsw-alias-state-success-primary); }
.dsv-bar[data-active="true"]:nth-child(5) { background: var(--dsw-alias-state-warn-primary); }
.dsv-record-msg { flex: 1; min-width: 0; font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; white-space: normal; }
.dsv-record-msg[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.dsv-spinner { width: 12px; height: 12px; flex: none; border-radius: 50%; border: 1.5px solid var(--dsw-alias-border-l3); border-top-color: var(--dsw-alias-state-business-primary); animation: dsv-spin 0.8s linear infinite; }
@keyframes dsv-spin { to { transform: rotate(360deg); } }

/* Per-message read-aloud control. */
.dsv-read-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; margin: 2px 0 8px; }
.dsv-read-btn { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 8px; border: none; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
.dsv-read-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dsv-read-btn:active { background: var(--dsw-alias-interactive-bg-active); }
.dsv-read-btn:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
.dsv-read-btn svg { display: block; flex: none; }
.dsv-read-bars { display: inline-flex; align-items: center; gap: 2px; height: 13px; }
.dsv-read-bars i { display: block; width: 2px; height: 10px; border-radius: 1px; background: var(--dsw-alias-state-business-primary); animation: dsv-read-pulse 0.8s ease-in-out infinite; }
.dsv-read-bars i:nth-child(2) { animation-delay: -0.6s; }
.dsv-read-bars i:nth-child(3) { animation-delay: -0.4s; }
.dsv-read-bars i:nth-child(4) { animation-delay: -0.2s; }
.dsv-read-error { font-size: 12px; line-height: 17px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.dsv-global-stop { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; border: none; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; white-space: nowrap; }
.dsv-global-stop:hover { background: var(--dsw-alias-interactive-bg-active); }
.dsv-global-stop:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
.dsv-global-stop svg { display: block; flex: none; }
@keyframes dsv-read-pulse { 0%, 100% { transform: scaleY(0.45); opacity: 0.55; } 50% { transform: scaleY(1); opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .dsv-spinner { animation: none; }
  .dsv-bar { transition: none; }
  .dsv-read-bars i { animation: none; }
}
`
