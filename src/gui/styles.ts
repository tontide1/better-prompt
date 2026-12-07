export const RUNNING_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none">
<circle cx="8" cy="8" r="6.5" stroke="currentColor" opacity="0.3"/>
<path d="M8 1.5a6.5 6.5 0 0 1 4.6 1.9" stroke="currentColor" stroke-linecap="round">
<animateTransform attributeName="transform" type="rotate" from="0 8 8" to="360 8 8" dur="1.2s" repeatCount="indefinite"/>
</path>
</svg>`

export const STYLE = `
.better-prompt-form {
	display: flex;
	flex-direction: column;
	gap: 8px;
	flex: 1;
	height: 100%;
	min-height: 0;
	width: 100%;
	box-sizing: border-box;
}
.better-prompt-toolbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	width: 100%;
}
.better-prompt-modes {
	display: flex;
	gap: 4px;
}
/* The shell's small button is 4px with a 0.5px ring and a downward shadow, which makes the top corners look sharper
   than the bottom ones. Both mode buttons share a 6px radius, and the selected one gets an inset ring that follows the
   radius instead of the offset shell shadow. */
.better-prompt-modes button.better-prompt-mode {
	border-radius: 6px;
	box-shadow: none;
}
.better-prompt-modes button.better-prompt-mode[data-variant="neutral"] {
	box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 14%, transparent);
}
.better-prompt-editor {
	box-sizing: border-box;
	width: 100%;
	flex: 1;
	min-height: 160px;
	padding: 10px 12px;
	border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	border-radius: 8px;
	background: color-mix(in srgb, currentColor 4%, transparent);
	color: inherit;
	font: inherit;
	line-height: 1.5;
	resize: none;
}
.better-prompt-editor:focus {
	border-color: color-mix(in srgb, currentColor 45%, transparent);
	outline: none;
}
.better-prompt-editor:focus-visible {
	outline: 2px solid color-mix(in srgb, currentColor 45%, transparent);
	outline-offset: 2px;
}
.better-prompt-editor:disabled {
	opacity: 0.65;
}
.better-prompt-preview {
	box-sizing: border-box;
	width: 100%;
	flex: 1;
	min-height: 160px;
	overflow-y: auto;
	padding: 10px 12px;
	border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	border-radius: 8px;
	background: color-mix(in srgb, currentColor 4%, transparent);
}
.better-prompt-actions {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	width: 100%;
}
.better-prompt-buttons {
	display: flex;
	gap: 8px;
}
.better-prompt-hint {
	margin: 0;
	font-size: 12px;
	opacity: 0.65;
}
.better-prompt-error {
	margin: 0;
	color: var(--v2-state-fg-danger, #e5484d);
	font-size: 12px;
}
`
