/**
 * dsh-session-hub — Client half.
 *
 * Adds one row to the bottom of a session row's "..." menu
 * (`sidebar.workspaces.session.menu.item`, order 500, after the shipped
 * archive row at 400), one confirmation dialog, and a recent-activity order for
 * the sidebar's Workspace groups.
 *
 * Two structural facts drive the shape of this file:
 *
 * 1. The dialog cannot live inside the menu row. The row unmounts with the
 *    menu (the shipped source says so outright: "The dialog lives outside the
 *    row menu because the row unmounts with the menu"), so the row only writes
 *    a request into a shared store and a separate `shell.overlay` entry
 *    renders the dialog. `shell.overlay` also receives no owner props, so the
 *    store is the only channel.
 * 2. Nothing from the harness may be imported here. The menu and dialog
 *    primitives are re-implemented below from their published markup and CSS,
 *    with classes renamed under the `dshsessionhub-` prefix and colours kept on
 *    theme tokens. React is the one shared module, taken from the page's
 *    frozen module table.
 *
 * @module dsh-session-hub/client
 */

window.__ModuleLoader__.load({
	id: 'dsh-session-hub',
	factory(require) {
		const React = require('react')
		const h = React.createElement
		const { Fragment, useEffect, useRef, useState, useSyncExternalStore, useLayoutEffect } = React

		/** Must equal the package name: the loader keys the factory by it. */
		const PLUGIN_ID = 'dsh-session-hub'

		/** Locale namespace for this package's own copy. */
		const NS = 'dshPurge'
		/** Host route (document-relative, so a mount prefix keeps working). */
		const DELETE_ROUTE = 'api/dsh-session-hub.delete'
		/** Multiplexed Host API route (used for read-only pre-delete inspection). */
		const API_ROUTE = 'api/dsh-session-hub.api'
		/** Default timeout for a delete request before surfacing an actionable error. */
		const DELETE_TIMEOUT_MS = 30000
		/** Timeout for the best-effort pre-delete impact preview. */
		const INSPECT_TIMEOUT_MS = 5000

		// ---------------------------------------------------------------------
		// Store
		// ---------------------------------------------------------------------

		/**
		 * Minimal observable store.
		 *
		 * `@deepseek-ai/dsh-client-store` is a harness package this plugin may
		 * not import, so the one behaviour needed here — a stable
		 * subscribe/getSnapshot pair for `useSyncExternalStore` — is local.
		 *
		 * @param initial - the initial snapshot.
		 * @returns a store whose methods keep stable identities.
		 */
		function createStore(initial) {
			let value = initial
			const listeners = new Set()
			return {
				getSnapshot: () => value,
				subscribe: (listener) => {
					listeners.add(listener)
					return () => { listeners.delete(listener) }
				},
				set: (next) => {
					if (Object.is(next, value)) return
					value = next
					for (const listener of Array.from(listeners)) listener()
				},
			}
		}

		// ---------------------------------------------------------------------
		// Icons (authored from the primitives' own path data)
		// ---------------------------------------------------------------------

		/**
		 * Wrap path children in the shared 16px icon frame.
		 *
		 * @param children - SVG children.
		 * @returns the SVG element.
		 */
		function icon16(children) {
			return h('svg', {
				width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
				xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true', strokeWidth: 1,
			}, children)
		}

		/** Trash glyph, matching the harness's own delete icon. */
		function TrashIcon() {
			const paths = [
				'M1.28149 3.88831H14.7187',
				'M5.41602 3.88833V2.47962C5.41602 2.29282 5.52492 2.11366 5.71876 1.98157C5.9126 1.84948 6.17551 1.77527 6.44964 1.77527H9.55053C9.82466 1.77527 10.0876 1.84948 10.2814 1.98157C10.4753 2.11366 10.5842 2.29282 10.5842 2.47962V3.88833',
				'M2.57349 3.88831L3.19366 13.2943C3.21937 13.5502 3.33952 13.7872 3.53065 13.9593C3.72178 14.1313 3.97016 14.2259 4.22729 14.2246H11.7728C12.0299 14.2259 12.2783 14.1313 12.4694 13.9593C12.6605 13.7872 12.7807 13.5502 12.8064 13.2943L13.4266 3.88831',
				'M6.44946 6.98926V11.1238',
				'M9.55054 6.98926V11.1238',
			]
			return icon16(paths.map((d, i) => h('path', { key: i, d, stroke: 'currentColor' })))
		}

		/** Close glyph for the dialog's corner button. */
		function CloseIcon() {
			return icon16([
				h('path', { key: 0, d: 'M2.5 2.5L13.5 13.5', stroke: 'currentColor' }),
				h('path', { key: 1, d: 'M13.5 2.5L2.5 13.5', stroke: 'currentColor' }),
			])
		}

		// ---------------------------------------------------------------------
		// Menu row primitives
		// ---------------------------------------------------------------------

		/**
		 * One `role="menuitem"` row, matching the primitives' `MenuItemButton`.
		 *
		 * Exactly one button per row: the menu's keyboard walk, its Tab
		 * selection test, and its focus return all read the DOM by
		 * `button[role="menuitem"]`, so a second button would corrupt them.
		 *
		 * @param props.children - the visible row label.
		 * @param props.icon - optional leading icon element.
		 * @param props.danger - destructive styling.
		 * @param props.separatorBefore - draw a group hairline above the row.
		 * @param props.disabled - render as unavailable.
		 * @param props.title - explanation shown on hover when unavailable.
		 * @param props.onSelect - click handler.
		 * @returns the row.
		 */
		function MenuItemButton({ children, icon, danger, separatorBefore, disabled, title, onSelect }) {
			return h('div', { className: 'dshsessionhub-item-wrap' },
				separatorBefore === true && h('div', { className: 'dshsessionhub-separator', role: 'separator' }),
				h('button', {
					type: 'button',
					role: 'menuitem',
					className: danger === true ? 'dshsessionhub-item dshsessionhub-item-danger' : 'dshsessionhub-item',
					disabled: disabled === true,
					title,
					onClick: onSelect,
				},
					icon !== undefined && h('span', { className: 'dshsessionhub-item-icon' }, icon),
					h('span', { className: 'dshsessionhub-item-label' }, children)))
		}

		// ---------------------------------------------------------------------
		// Dialog primitives
		// ---------------------------------------------------------------------

		const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'
		const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])

		/** Elements whose automatic-focus ring is currently suppressed. */
		const autoFocusReleases = new WeakMap()
		/** Per-document stack of open modal layers. */
		const modalLayers = new WeakMap()

		/**
		 * Focus an element without showing the pointer-style focus ring, until
		 * the user navigates by keyboard.
		 *
		 * The theme styles `[data-dsh-automatic-focus]`, so the marker
		 * attribute is what suppresses the ring.
		 *
		 * @param element - the element to focus.
		 */
		function focusWithoutRing(element) {
			const existing = autoFocusReleases.get(element)
			if (existing !== undefined) existing()
			const release = () => {
				element.removeAttribute('data-dsh-automatic-focus')
				element.removeEventListener('blur', release)
				element.removeEventListener('keydown', navigate, true)
				autoFocusReleases.delete(element)
			}
			const navigate = (event) => {
				if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
				if (NAV_KEYS.has(event.key)) release()
			}
			autoFocusReleases.set(element, release)
			element.setAttribute('data-dsh-automatic-focus', '')
			element.addEventListener('blur', release)
			element.addEventListener('keydown', navigate, true)
			element.focus()
			if (!element.matches(':focus')) release()
		}

		/**
		 * Own one dialog's Escape handling, Tab trap, initial focus, and focus
		 * restoration.
		 *
		 * Only the topmost layer consumes Escape, and an open menu keeps
		 * precedence so its own Escape still closes the menu first.
		 *
		 * @param dialogRef - ref to the dialog element.
		 * @param open - whether the dialog is showing.
		 * @param onClose - invoked on Escape.
		 */
		function useModalLayer(dialogRef, open, onClose) {
			const closeRef = useRef(onClose)
			closeRef.current = onClose
			useLayoutEffect(() => {
				const element = dialogRef.current
				if (open !== true || element === null) return undefined
				const doc = element.ownerDocument
				const previous = doc.activeElement
				const stack = modalLayers.get(doc) ?? []
				if (!modalLayers.has(doc)) modalLayers.set(doc, stack)
				const layer = { element, close: () => closeRef.current() }
				stack.push(layer)

				const initial = element.querySelector('[data-modal-autofocus]') ?? element.querySelector(FOCUSABLE) ?? element
				if (!element.contains(doc.activeElement)) focusWithoutRing(initial)

				const onKeyDown = (event) => {
					if (stack[stack.length - 1] !== layer || event.defaultPrevented) return
					// IME guard: composition keys must never act as navigation.
					if (event.isComposing || event.keyCode === 229) return
					if (event.ctrlKey || event.altKey || event.metaKey) return
					if (event.key === 'Escape' && event.shiftKey !== true) {
						event.preventDefault()
						if (event.repeat !== true) closeRef.current()
						return
					}
					if (event.key !== 'Tab') return
					// An open menu owns its own keys.
					if (doc.activeElement !== null && doc.activeElement.closest('[role="menu"]') !== null) return
					const items = Array.from(element.querySelectorAll(FOCUSABLE))
					const first = items[0] ?? element
					const last = items[items.length - 1] ?? element
					const active = doc.activeElement
					const atEdge = event.shiftKey === true ? active === first : active === last
					if (active === element || element.contains(active) === false || atEdge) {
						event.preventDefault()
						;(event.shiftKey === true ? last : first).focus()
					}
				}
				doc.addEventListener('keydown', onKeyDown)
				return () => {
					const wasTop = stack[stack.length - 1] === layer
					const index = stack.indexOf(layer)
					if (index >= 0) stack.splice(index, 1)
					doc.removeEventListener('keydown', onKeyDown)
					if (stack.length === 0) modalLayers.delete(doc)
					if (!wasTop) return
					const fallback = stack[stack.length - 1]
					const target = previous instanceof HTMLElement && previous.isConnected
						? previous
						: fallback?.element
					if (target !== undefined && target.isConnected) focusWithoutRing(target)
				}
			}, [dialogRef, open])
		}

		/**
		 * Centered dialog matching the harness `Modal`, minus the portal.
		 *
		 * The enclosing `shell.overlay` layer is already frame-wide, so a
		 * `position: fixed` dialog needs no portal — which also keeps this
		 * file free of a `react-dom` import.
		 *
		 * @param props.open - whether to render.
		 * @param props.onClose - dismissal handler.
		 * @param props.title - dialog title, also its accessible name.
		 * @param props.closeLabel - accessible name for the corner button.
		 * @param props.description - optional lead paragraph.
		 * @param props.children - optional body.
		 * @param props.footer - optional footer actions.
		 * @returns the dialog, or null.
		 */
		function PurgeModal({ open, onClose, title, closeLabel, description, children, footer }) {
			const dialogRef = useRef(null)
			// Called before the early return so hook order stays stable.
			useModalLayer(dialogRef, open, onClose)
			if (open !== true) return null
			return h('div', { className: 'dshsessionhub-modal-root', role: 'presentation' },
				h('div', { className: 'dshsessionhub-modal-mask', 'aria-hidden': 'true', onClick: onClose }),
				h('div', {
					ref: dialogRef,
					tabIndex: -1,
					className: 'dshsessionhub-modal-dialog',
					role: 'dialog',
					'aria-modal': 'true',
					'aria-label': title,
				},
					h('div', { className: 'dshsessionhub-modal-content' },
						h('div', { className: 'dshsessionhub-modal-header' },
							h('h2', { className: 'dshsessionhub-modal-title' }, title),
							h('button', {
								type: 'button',
								className: 'dshsessionhub-modal-close',
								'aria-label': closeLabel,
								onClick: onClose,
							}, CloseIcon())),
						description !== undefined && description !== '' &&
							h('p', { className: 'dshsessionhub-modal-description' }, description),
						children !== undefined && h('div', { className: 'dshsessionhub-modal-body' }, children)),
					footer !== undefined && h('div', { className: 'dshsessionhub-modal-footer' }, footer)))
		}

		/**
		 * Outlined dialog action, matching the harness `Button`.
		 *
		 * @param props.danger - destructive text colour.
		 * @param props.disabled - unavailable.
		 * @param props.autoFocus - marks the initial focus target.
		 * @param props.onClick - click handler.
		 * @param props.children - label.
		 * @returns the button.
		 */
		function PurgeButton({ danger, disabled, autoFocus, onClick, children }) {
			return h('button', {
				type: 'button',
				className: danger === true ? 'dshsessionhub-button dshsessionhub-button-danger' : 'dshsessionhub-button',
				disabled: disabled === true,
				'data-modal-autofocus': autoFocus === true ? '' : undefined,
				onClick,
			}, children)
		}

		// ---------------------------------------------------------------------
		// The menu row
		// ---------------------------------------------------------------------

		/**
		 * The `sidebar.workspaces.session.menu.item` row.
		 *
		 * The label follows the row's archive state, so one registration serves
		 * both requested entries: a normal row reads "删除会话" and an archived
		 * row reads "删除归档". Both name the same permanent deletion.
		 *
		 * @param props.sessionId - the session this occurrence belongs to.
		 * @param props.displayTitle - its display title.
		 * @param props.useMenuOpenState - the menu's own open state.
		 * @param props.useWorkspaces - workspace snapshot selector (archive set).
		 * @param props.useSessionStatus - session status selector (running hint).
		 * @param props.requestDelete - opens the confirmation dialog.
		 * @param props.t - locale lookup for this namespace.
		 * @returns the row.
		 */
		function PurgeMenuItem(props) {
			const { sessionId, displayTitle, useMenuOpenState, useWorkspaces, requestDelete, t } = props
			const [, setMenuOpen] = useMenuOpenState()
			const archived = useWorkspaces((state) => Array.isArray(state?.archivedSessionIds)
				&& state.archivedSessionIds.includes(sessionId))
			return h(MenuItemButton, {
				separatorBefore: true,
				danger: true,
				icon: TrashIcon(),
				onSelect: () => {
					// Close first, then act: the row unmounts with the menu.
					setMenuOpen(false)
					requestDelete(sessionId, displayTitle)
				},
			}, t(archived === true ? 'menu.deleteArchived' : 'menu.deleteSession'))
		}

		// ---------------------------------------------------------------------
		// The confirmation dialog
		// ---------------------------------------------------------------------

		/**
		 * The `shell.overlay` entry: one dialog per pending request, plus the
		 * after-the-fact notice for a row that cannot leave yet.
		 *
		 * @param props.requestStore - the shared request store.
		 * @param props.noticeStore - the shared notice store.
		 * @param props.settle - UI reconciliation after a successful deletion.
		 * @param props.t - locale lookup.
		 * @returns the dialog, or null when nothing is pending.
		 */
		function DeleteConfirmDialog({ requestStore, noticeStore, settle, t }) {
			const request = useSyncExternalStore(requestStore.subscribe, requestStore.getSnapshot)
			const notice = useSyncExternalStore(noticeStore.subscribe, noticeStore.getSnapshot)
			// Keyed by session so in-flight and error state die with each request.
			return h(Fragment, null,
				request !== null && h(DeleteConfirmForm, { key: request.sessionId, request, requestStore, noticeStore, settle, t }),
				notice !== null && h(DeleteNoticeDialog, { key: notice, notice, noticeStore, t }))
		}

		/**
		 * The notice shown when a session was destroyed but the Host still holds
		 * it in memory, so its row will only leave on the next restart.
		 *
		 * Saying nothing here was the original defect: the row stays, the dialog
		 * closes, and the user is left with a session whose files are gone and no
		 * explanation. DSH exposes no way for a plugin to evict a live host
		 * session — the only disposer is owned by the fiber that created it — so
		 * the notice states the one thing that actually clears it.
		 *
		 * @param props.notice - the notice key identifying the outcome.
		 * @param props.noticeStore - the shared notice store.
		 * @param props.t - locale lookup.
		 * @returns the notice dialog.
		 */
		function DeleteNoticeDialog({ notice, noticeStore, t }) {
			const close = () => noticeStore.set(null)
			return h(PurgeModal, {
				open: true,
				onClose: close,
				closeLabel: t('close'),
				title: t('notice.title'),
				description: t('notice.desc'),
				footer: h(PurgeButton, { autoFocus: true, onClick: close }, t('notice.action')),
			}, h('div', { className: 'dshsessionhub-status', role: 'status' }, t('notice.detail', { key: String(notice) })))
		}

		/**
		 * One request's dialog body, owning its own pending and error state.
		 *
		 * @param props.request - the pending request.
		 * @param props.requestStore - the shared request store.
		 * @param props.noticeStore - the shared notice store.
		 * @param props.settle - UI reconciliation after a successful deletion.
		 * @param props.t - locale lookup.
		 * @returns the dialog.
		 */
		/**
		 * Format a byte count into a short human-readable string.
		 *
		 * @param bytes - non-negative byte count.
		 * @returns formatted size string.
		 */
		function formatBytes(bytes) {
			if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
			if (bytes < 1024) return `${Math.trunc(bytes)} B`
			if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
			if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
			return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
		}

		/**
		 * Build the short impact preview summary shown inside the confirm dialog.
		 *
		 * @param preview - the host's `inspect` payload.
		 * @param t - locale lookup.
		 * @returns summary text, or empty string when nothing meaningful to show.
		 */
		function previewSummary(preview, t) {
			if (preview === null || preview === undefined) return ''
			const parts = []
			if (typeof preview.totalBytes === 'number' && preview.totalBytes > 0) {
				parts.push(t('preview.reclaim', { size: formatBytes(preview.totalBytes) }))
			}
			const cascade = typeof preview.cascadeCount === 'number' ? preview.cascadeCount : 0
			const runningCascade = typeof preview.runningCascadeCount === 'number' ? preview.runningCascadeCount : 0
			if (cascade > 0) {
				parts.push(t('preview.cascade', { count: String(cascade) }))
				if (runningCascade > 0) {
					parts.push(t('preview.cascadeRunning', { count: String(runningCascade) }))
				}
			}
			return parts.join(' · ')
		}

		function DeleteConfirmForm({ request, requestStore, noticeStore, settle, t }) {
			const [deleting, setDeleting] = useState(false)
			const [error, setError] = useState(null)
			const [preview, setPreview] = useState(request.preview ?? null)

			if (typeof useEffect === 'function') {
				useEffect(() => {
					if (typeof request.inspect !== 'function') return undefined
					let cancelled = false
					Promise.resolve(request.inspect())
						.then((info) => {
							if (!cancelled && info !== null && typeof info === 'object') setPreview(info)
						})
						.catch(() => {
							// Preview is strictly best-effort; never block or fail the dialog.
						})
					return () => { cancelled = true }
				}, [request.sessionId])
			}

			const isRunning = preview?.running === true
			const summary = isRunning ? '' : previewSummary(preview, t)
			const close = () => {
				// Not cancellable while the deletion is in flight.
				if (deleting) return
				requestStore.set(null)
			}
			const confirm = () => {
				if (isRunning) return
				setDeleting(true)
				setError(null)
				request.run()
					.then(async (result) => {
						// Settling is cosmetic and must never be reported as a
						// failed deletion: the Host has already destroyed the
						// session by the time this runs. It is awaited so a row
						// that cannot leave yet produces its notice after the
						// refresh attempts, not before.
						let removed = false
						try {
							removed = (await settle?.(request.sessionId, result)) === true
						} catch (reason) {
							console.warn('dsh-session-hub: post-delete refresh failed', reason)
						}
						setDeleting(false)
						requestStore.set(null)
						// The row could not be removed AND the Host could not evict
						// the session from its live store, so the catalog union will
						// keep re-listing it. Say so instead of leaving a dead row.
						// When `evicted` is true the row is genuinely gone and no
						// notice is warranted.
						if (!removed && result?.evicted !== true && result?.wasLive === true) {
							noticeStore.set(request.sessionId)
						}
					})
					.catch((reason) => {
						setDeleting(false)
						setError(reason instanceof Error ? reason.message : String(reason))
					})
			}
			return h(PurgeModal, {
				open: true,
				onClose: close,
				closeLabel: t('close'),
				title: t('confirm.title'),
				description: t('confirm.desc', { title: request.displayTitle }),
				footer: h(Fragment, null,
					h(PurgeButton, { disabled: deleting, autoFocus: true, onClick: close }, t('cancel')),
					h(PurgeButton, { danger: true, disabled: deleting || isRunning, onClick: confirm }, t('confirm.action'))),
			},
				summary !== '' && h('div', { className: 'dshsessionhub-preview', role: 'note' }, summary),
				isRunning && h('div', { className: 'dshsessionhub-error', role: 'alert' }, t('preview.running')),
				deleting && h('div', { className: 'dshsessionhub-status', role: 'status' }, t('confirm.pending')),
				error !== null && h('div', { className: 'dshsessionhub-error', role: 'alert' }, error))
		}

		// ---------------------------------------------------------------------
		// Styles
		// ---------------------------------------------------------------------

		/**
		 * Row and dialog styles, copied from the harness primitives.
		 *
		 * Class names are re-prefixed; colours stay on theme tokens (with
		 * literal fallbacks so a renamed token degrades rather than breaks).
		 * The menu renders in a portal, so these cannot be scoped to the
		 * plugin's own subtree — they go in one `<style>` in `document.head`.
		 */
		const CSS = `
.dshsessionhub-item-wrap { position: relative; }
.dshsessionhub-item {
  display: flex; align-items: center; gap: 6px; width: 100%;
  min-height: 34px; padding: 6px 8px; border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent; cursor: pointer; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-primary); text-align: left;
}
.dshsessionhub-item:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshsessionhub-item:focus-visible:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover); outline: none;
}
.dshsessionhub-item:disabled { opacity: 0.4; cursor: not-allowed; }
.dshsessionhub-item-danger { color: var(--dsw-alias-state-error-primary); }
.dshsessionhub-item-danger .dshsessionhub-item-icon { color: var(--dsw-alias-state-error-primary); }
.dshsessionhub-item-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); }
.dshsessionhub-item-danger:focus-visible:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-danger); outline: none;
}
.dshsessionhub-item-icon {
  display: inline-flex; flex: none; width: 14px; height: 14px;
  align-items: center; justify-content: center; color: var(--dsw-alias-menu-icon);
}
.dshsessionhub-item-icon svg { width: 14px; height: 14px; }
.dshsessionhub-item-label {
  flex: 1; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap;
}
.dshsessionhub-separator {
  height: 0.5px; margin: 3px 2px; background: var(--dsw-alias-border-l2);
}
.dshsessionhub-modal-root {
  pointer-events: auto; position: fixed; inset: 0; z-index: 1000;
  display: flex; align-items: center; justify-content: center;
  padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px;
}
.dshsessionhub-modal-mask {
  position: absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 0;
  backdrop-filter: var(--dsw-mask-blur, blur(2px));
}
.dshsessionhub-modal-mask::after {
  content: ''; position: absolute; inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  animation: dshsessionhub-enter var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease);
}
.dshsessionhub-modal-dialog {
  box-sizing: border-box; position: relative; z-index: 1;
  display: flex; flex-direction: column; gap: 20px;
  width: min(380px, 100%); padding: 0 0 24px; overflow: hidden; border: 0;
  border-radius: var(--dsw-radius-panel, 28px);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, 0 3px 8px rgba(0,0,0,0.04));
  animation: dshsessionhub-enter var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease);
}
.dshsessionhub-modal-dialog:focus { outline: none; }
@keyframes dshsessionhub-enter { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .dshsessionhub-modal-mask::after, .dshsessionhub-modal-dialog { animation: none; }
}
.dshsessionhub-modal-content { display: flex; flex-direction: column; width: 100%; }
.dshsessionhub-modal-header {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; padding: 22px 14px 12px 24px;
}
.dshsessionhub-modal-title {
  margin: 0; font-size: 16px; line-height: 24px; font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dshsessionhub-modal-close {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary);
}
.dshsessionhub-modal-close:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshsessionhub-modal-description {
  margin: 0; padding: 0 24px; font-size: 14px; line-height: 22px;
  font-weight: 400; color: var(--dsw-alias-label-primary);
}
.dshsessionhub-modal-body {
  display: flex; flex-direction: column; min-width: 0;
  margin-top: 20px; padding: 0 24px;
}
.dshsessionhub-modal-footer {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 8px; padding: 0 24px;
}
.dshsessionhub-button {
  box-sizing: border-box; display: inline-flex; align-items: center;
  justify-content: center; gap: 4px; height: 36px; padding: 0 14px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 12px);
  cursor: pointer; font-size: 14px; line-height: 22px;
  color: var(--dsw-alias-label-primary); background: transparent;
}
.dshsessionhub-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshsessionhub-button:disabled { cursor: not-allowed; opacity: 0.4; }
.dshsessionhub-button-danger:not(:disabled) { color: var(--dsw-alias-state-error-primary); }
.dshsessionhub-status {
  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
}
.dshsessionhub-preview {
  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
  padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-interactive-bg-hover);
}
.dshsessionhub-error {
  color: var(--dshsessionhub-error, var(--dsw-alias-state-error-primary));
  margin-top: 8px; font-size: 12px; line-height: 18px;
}
`

		/** Dictionary for both shipped locales. */
		const DICTIONARIES = {
			zh: {
				'menu.deleteSession': '删除会话',
				'menu.deleteArchived': '删除归档',
				'confirm.title': '永久删除这个会话？',
				'confirm.desc': '“{title}”的对话记录、工作区记录、缓存与文件快照将被彻底清除，无法恢复。',
				'confirm.action': '确认删除',
				'confirm.pending': '正在删除…',
				'preview.reclaim': '预计释放约 {size}',
				'preview.cascade': '含 {count} 个子代理会话将一并清除',
				'preview.cascadeRunning': '其中 {count} 个仍在运行将被跳过',
				'preview.running': '这个会话仍在运行，无法删除。请先停止它。',
				'notice.title': '记录已删除，但这一行还在',
				'notice.desc': '对话记录、工作区数据与文件快照已被彻底清除，无法恢复。',
				'notice.detail': '这个会话当前还在 DSH 进程里运行着，所以它的条目会被重新列出来，直到重启 DSH 才会消失。重启后就不会再出现了。',
				'notice.action': '知道了',
				'cancel': '取消',
				'close': '关闭',
			},
			en: {
				'menu.deleteSession': 'Delete session',
				'menu.deleteArchived': 'Delete archive',
				'confirm.title': 'Permanently delete this session?',
				'confirm.desc': 'The conversation log, workspace records, cache and file snapshots for “{title}” will be destroyed. This cannot be undone.',
				'confirm.action': 'Delete',
				'confirm.pending': 'Deleting…',
				'preview.reclaim': 'Reclaims ~{size}',
				'preview.cascade': 'includes {count} subagent session(s)',
				'preview.cascadeRunning': '{count} still running will be skipped',
				'preview.running': 'This session is still running and cannot be deleted. Stop it first.',
				'notice.title': 'Records deleted, but the row is still there',
				'notice.desc': 'The conversation log, workspace data and file snapshots were destroyed. This cannot be undone.',
				'notice.detail': 'This session is still held by the running DSH process, so its row keeps being listed and will only disappear after you restart DSH.',
				'notice.action': 'Got it',
				'cancel': 'Cancel',
				'close': 'Close',
			},
		}

		/**
		 * Best-effort read-only inspection before confirming deletion.
		 *
		 * Returns null on any failure or timeout so the confirmation dialog
		 * degrades silently rather than blocking deletion.
		 *
		 * @param sessionId - the session to inspect.
		 * @returns the impact summary, or null.
		 */
		async function requestInspect(sessionId) {
			const controller = typeof AbortController === 'function' ? new AbortController() : null
			const timer = controller !== null && typeof globalThis.setTimeout === 'function'
				? globalThis.setTimeout(() => controller.abort(), INSPECT_TIMEOUT_MS)
				: null
			try {
				const init = {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ action: 'inspect', sessionId }),
				}
				if (controller !== null) init.signal = controller.signal
				const response = await fetch(API_ROUTE, init)
				const payload = await response.json()
				return payload !== null && payload.ok === true ? payload : null
			} catch {
				return null
			} finally {
				if (timer !== null) globalThis.clearTimeout?.(timer)
			}
		}

		/**
		 * Ask the Host half to delete one session.
		 *
		 * The route sits behind Connection's `/api` route, so the
		 * Host/Origin fence and the browser-session cookie are applied before
		 * the handler runs and no token is handled here. The URL is
		 * document-relative so a mount prefix keeps working.
		 *
		 * @param sessionId - the session to destroy.
		 * @returns resolution once the Host confirms deletion.
		 * @throws with the Host's own message when it refuses.
		 */
		async function requestPurge(sessionId) {
			const override = Number(globalThis.__DSH_SESSION_HUB_DELETE_TIMEOUT_MS__)
			const timeoutMs = Number.isFinite(override) && override > 0 ? override : DELETE_TIMEOUT_MS
			const controller = typeof AbortController === 'function' ? new AbortController() : null
			let timedOut = false
			const timer = controller !== null && typeof globalThis.setTimeout === 'function'
				? globalThis.setTimeout(() => {
					timedOut = true
					controller.abort()
				}, timeoutMs)
				: null
			let response
			try {
				const init = {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ sessionId }),
				}
				if (controller !== null) init.signal = controller.signal
				response = await fetch(DELETE_ROUTE, init)
			} catch (reason) {
				if (timedOut === true) {
					throw new Error('删除请求超时（超过 30 秒未收到响应）。请求可能已在宿主执行，请核对会话列表后再决定是否重试。')
				}
				throw new Error('无法连接到 Harness 主进程：' + String(reason?.message ?? reason))
			} finally {
				if (timer !== null) globalThis.clearTimeout?.(timer)
			}
			let payload = null
			try {
				payload = await response.json()
			} catch {
				// Fall through to the status-based message below.
			}
			if (payload !== null && payload.ok === true) return payload
			const message = typeof payload?.message === 'string' && payload.message !== ''
				? payload.message
				: `删除失败（HTTP ${response.status}）`
			throw new Error(message)
		}

		/**
		 * Choose an existing Session to show once the current one is gone.
		 *
		 * A Session in the same working directory wins, so the view stays in
		 * the Workspace the user was working in; a non-blank Session is
		 * preferred over an untouched one. Archived Sessions are skipped,
		 * because the harness refuses to open one. Nothing is ever created: a
		 * blank row already in the catalog is a real, existing Session and is
		 * used as a last resort so the view has somewhere to land.
		 *
		 * @param ctx - the Client plugin context, for the archive set.
		 * @param sessions - the Client sessions service, when present.
		 * @param sessionId - the Session being destroyed.
		 * @returns an id to open, or undefined when the catalog is empty.
		 */
		function replacementFor(ctx, sessions, sessionId) {
			const snapshot = sessions?.list?.getSnapshot?.()
			const ids = Array.isArray(snapshot?.ids) ? snapshot.ids : []
			const byId = snapshot?.byId ?? {}
			// The archive set lives on the workspaces service, not the catalog.
			const archived = new Set(ctx.get('workspaces')?.list?.getSnapshot?.()?.archivedSessionIds ?? [])
			const others = ids.filter((id) => id !== sessionId && byId[id] !== undefined && !archived.has(id))
			const cwd = byId[sessionId]?.cwd
			return others.find((id) => byId[id].blank !== true && cwd !== undefined && byId[id].cwd === cwd)
				?? others.find((id) => byId[id].blank !== true)
				?? others.find((id) => byId[id].blank === true)
				?? others[0]
		}

		/**
		 * Bring the UI back in line with the deletion the Host just performed.
		 *
		 * The deletion happens entirely on the Host's filesystem, so nothing
		 * here announces it: the sidebar catalog is pulled from the Host and
		 * would otherwise keep showing the row. Three traps live in that pull,
		 * and all are handled here.
		 *
		 * 1. `uiWorkspace.startSession()` must never be used to leave the view.
		 *    Its contract is "Start a New Session flow and navigate to its
		 *    Session" — it is the Ctrl+N action, and it CREATES a Session.
		 *    Destroying one row must not leave a fresh blank Session behind, so
		 *    the view moves to an existing Session instead, and stays put when
		 *    the catalog has none.
		 * 2. `sessions.refresh()` is single-flight: a pull already in flight
		 *    when the deletion landed resolves with a list that still carries
		 *    the deleted row, and no new pull is issued. The catalog is
		 *    therefore re-checked and the pull repeated while the row is still
		 *    listed, which is what makes the row actually disappear.
		 * 3. An archived row is listed from the registry's archive set, not
		 *    only from the catalog. Deleting an archived Session therefore has
		 *    to drop that membership too, or the row survives as a ghost whose
		 *    files are already gone. The Host does this in the same operation;
		 *    the Client's own archive set is refreshed here so the row leaves
		 *    the archived section without waiting for a reconnect.
		 * 4. The row can still be re-added by the HOST, and that is outside the
		 *    Client's reach. The Host catalog is a union of persisted records and
		 *    live sessions (`dsh-session-query/lib/index.js:95-116`,
		 *    `SessionCorpus.listSessions()`), and the live part wins by id, so a
		 *    session still attached in the Host's SessionStore is re-listed on
		 *    EVERY pull no matter how often the Client refreshes. Only a process
		 *    restart empties that store. Two earlier explanations for the
		 *    surviving row were wrong and are deliberately not relied on here: a
		 *    resident Client reference does NOT re-inject an ordinary row
		 *    (`projectList()` re-injects only rows that have a
		 *    `subagentAddress`), and a pull cannot resurrect a row either
		 *    (`mergeOrderedBaseline` keeps only ids present in the fresh Host
		 *    baseline). So when the Host reports the session was still live, the
		 *    honest outcome is a notice, not a silent no-op.
		 *
		 * Every service is optional and read through `ctx.get`, so a
		 * composition without them still deletes; it just refreshes later.
		 *
		 * @param ctx - the Client plugin context.
		 * @param sessionId - the session that was deleted.
		 * @returns whether the row is gone from the Client catalog.
		 */
		async function settleAfterDelete(ctx, sessionId, result) {
			try {
				const sessions = ctx.get('sessions')
				const uiWorkspace = ctx.get('uiWorkspace')
				const row = sessions?.list?.getSnapshot?.()?.byId?.[sessionId]
				if ((row?.retainedBy?.mainView ?? 0) > 0) {
					const replacement = replacementFor(ctx, sessions, sessionId)
					// Best-effort: an unknown or already-gone target must not stop
					// the row from being removed by the steps below.
					try {
						if (replacement !== undefined) uiWorkspace?.openSession?.(replacement)
					} catch (reason) {
						console.warn('dsh-session-hub: could not leave the deleted session', reason)
					}
				}

				// Tell the Session Controller the Session is gone. This is the
				// harness's own removal path (`handleSessionRemoved`): it records
				// a `remove` mutation, so the id leaves `summaries` on the next
				// publish.
				try {
					sessions?.handleSessionRemoved?.(sessionId)
				} catch {
					// A composition without the Controller refreshes later instead.
				}

				// Deliberately NOT calling `uiWorkspace.archiveSession()` here.
				// Archiving is not hiding: the sidebar renders the ARCHIVED view
				// from the same catalog filtered by `archived.has(id)`
				// (`case "only"` in `sessionVisible`, dsh-client-ui-workspace
				// client.js:363). Archiving therefore RELOCATES the row into the
				// archived section instead of removing it, which is exactly the
				// reported bug. The Host evicts the session from its live store
				// instead, so the id leaves the catalog and disappears from every
				// view at once.

				// Re-pull so the catalog reflects the eviction, then judge success by
				// catalog membership. This is the right test now: the Host has
				// evicted the session, so the catalog no longer lists it — and the
				// catalog is what BOTH the default and the archived view render
				// from, so leaving it is what removes the row everywhere.
				for (let attempt = 0; attempt < 4; attempt++) {
					await sessions?.refresh?.()
					if (rowIsGone(ctx, sessionId)) return true
				}
				return rowIsGone(ctx, sessionId)
			} catch (reason) {
				// Settling is cosmetic: the deletion already happened, so a
				// failure here must not be reported as a failed deletion.
				console.warn('dsh-session-hub: post-delete refresh failed', reason)
				return false
			}
		}

		/**
		 * Whether a session's row has left the catalog entirely.
		 *
		 * This is the only condition that removes a row from BOTH sidebar views,
		 * because both render from the same catalog and differ only in how they
		 * filter it by the archive set:
		 *
		 *     case "default": return !archived.has(session.id)   // archived => hidden
		 *     case "only":    return  archived.has(session.id)   // archived => shown
		 *
		 * No single archive membership satisfies both, so "gone from the catalog"
		 * is the property to assert. The Host makes it true by evicting the
		 * session from its `SessionStore`, which is what stops the catalog union
		 * (`persisted ∪ live`, dsh-session-query/lib/index.js:95-116) from
		 * re-listing it.
		 *
		 * @param ctx - the Client plugin context.
		 * @param sessionId - the session that was deleted.
		 * @returns whether the id has left the catalog.
		 */
		function rowIsGone(ctx, sessionId) {
			return ctx.get('sessions')?.list?.getSnapshot?.()?.byId?.[sessionId] === undefined
		}

		// ---------------------------------------------------------------------
		// Workspace ordering: recent activity first
		// ---------------------------------------------------------------------

		/**
		 * How long a Workspace first seen empty keeps the top slot.
		 *
		 * The rule is "until it has a Session, or until you leave it". The second
		 * half is not observable from a Client plugin — nothing here can tell
		 * what the user is looking at — so this window stands in for it: a
		 * Workspace the user just created stays findable, and one that was
		 * created and forgotten stops squatting on the top slot.
		 */
		const NEW_WORKSPACE_GRACE_MS = 120000

		/** How often a deferred order re-checks whether the list is still in use. */
		const ORDERING_SETTLE_MS = 250

		/**
		 * Sessions that take part in their Workspace's recency rank.
		 *
		 * This mirrors the sidebar's own visibility rules, because ranking by a
		 * row the list does not draw is the defect worth preventing:
		 * `sessionVisible` rejects `origin === 'subagent'` outright, and an
		 * archived Session is relocated into the archived view rather than shown
		 * beside its siblings.
		 *
		 * @param workspace - one Workspace projection row.
		 * @param byId - the Session catalog keyed by Session id.
		 * @param archived - the registry-global archive set.
		 * @returns the participating Session rows.
		 */
		function rankedSessions(workspace, byId, archived) {
			const rows = []
			for (const id of workspace.sessionIds ?? []) {
				const row = byId[id]
				if (row === undefined) continue
				if (row.origin === 'subagent') continue
				if (archived.has(id)) continue
				rows.push(row)
			}
			return rows
		}

		/**
		 * Rank Workspace ids: work in flight first, then newest activity, then
		 * empty Workspaces, with the incoming order as the tie-breaker.
		 *
		 * The recency key is the newest `updatedAt` among the Workspace's
		 * participating Sessions, which is `max(createdAt, lastPromptAt)`. The
		 * Host advances it only for a user-authored message and pushes it live on
		 * `api-session/activity`, so "recent" means "you last said something
		 * here" — not "something is running here". That gap is why tier 1 exists:
		 * a long run would otherwise sink below a Workspace the user merely
		 * glanced at.
		 *
		 * Ties keep the incoming order, which makes this a stable refinement of
		 * the Host's order rather than a reshuffle.
		 *
		 * @param input.items - Workspaces in the Host's own order.
		 * @param input.byId - the Session catalog keyed by Session id.
		 * @param input.archivedSessionIds - the registry-global archive set.
		 * @param input.graceIds - Workspaces held above everything.
		 * @returns every Workspace id, ordered.
		 */
		function orderWorkspaceIds({ items, byId, archivedSessionIds, graceIds }) {
			const archived = new Set(archivedSessionIds ?? [])
			const grace = graceIds ?? new Set()
			const ranked = items.map((item, index) => {
				const rows = rankedSessions(item, byId, archived)
				let activity = 0
				let running = false
				for (const row of rows) {
					if (typeof row.updatedAt === 'number' && row.updatedAt > activity) activity = row.updatedAt
					if (row.running === true) running = true
				}
				// 0: just created and still empty. 1: work in flight. 3: nothing
				// to rank, so it trails instead of competing on a zero timestamp.
				const tier = grace.has(item.workspaceId) === true ? 0
					: running === true ? 1
						: rows.length === 0 ? 3 : 2
				return { id: item.workspaceId, index, activity, tier }
			})
			ranked.sort((left, right) => left.tier - right.tier
				|| right.activity - left.activity
				|| left.index - right.index)
			return ranked.map((row) => row.id)
		}

		/**
		 * Whether an order update has to wait for the user to stop pointing at
		 * the list.
		 *
		 * Both halves are read from the document, because a Client plugin holds
		 * no ref into the sidebar. The row marker is the sidebar's own
		 * `data-row-key` attribute (dsh-client-ui-workspace/lib/client.js:1955
		 * and :2256); if a future Host renames it, hovering simply stops freezing
		 * and the order keeps updating live — nothing breaks.
		 *
		 * A menu or dialog counts only while it actually has client rects. A
		 * layer that stays mounted but hidden would otherwise freeze the order
		 * forever, and the deferred order's watch would poll for nothing.
		 *
		 * @param hover - the hover flag maintained by the pointer listeners.
		 * @returns whether applying a new order should wait.
		 */
		function orderingFrozen(hover) {
			if (hover.hovering) return true
			const doc = globalThis.document
			if (typeof doc?.querySelectorAll !== 'function') return false
			for (const layer of doc.querySelectorAll('[role="menu"],[role="dialog"],[role="listbox"]')) {
				if (typeof layer?.getClientRects !== 'function') continue
				if (layer.getClientRects().length > 0) return true
			}
			return false
		}

		/**
		 * Order the sidebar's Workspace groups by recent activity.
		 *
		 * The derived order is installed into the Client Workspace model's view
		 * only (`installOrder`), never written back to the durable registry. The
		 * Host owns that array and changing it costs one `fsync` + `rename` of
		 * `workspace.json` per call, so an order that keeps moving has no
		 * business overwriting durable state — and the official drag keeps
		 * working on that array.
		 *
		 * The model re-installs the Host order on every stream baseline and on
		 * every Host-confirmed reorder, so this re-applies after each of them
		 * rather than installing once. `installOrder` is an internal method
		 * rather than a published one, so its disappearance is reported once and
		 * then survived: the sidebar keeps the official order.
		 *
		 * @param ctx - the Client plugin context, with `workspaces` and
		 * `sessions` already present.
		 * @returns a disposer.
		 */
		function installWorkspaceOrdering(ctx) {
			const service = ctx.get('workspaces')
			// A composition without the Workspace controller has no sidebar to
			// order, which is a configuration and not a fault.
			if (service === undefined) return () => {}
			const model = service.list
			if (typeof model?.installOrder !== 'function' || typeof model?.getSnapshot !== 'function') {
				console.warn('dsh-session-hub: the Workspace model no longer exposes installOrder; the sidebar keeps its own Workspace order')
				return () => {}
			}

			/** Workspaces first seen empty, with the deadline of their grace. */
			const graceUntil = new Map()
			/** Every Workspace id ever seen; the first snapshot only seeds it. */
			const seen = new Set()
			let seeded = false
			/** Set once a recompute was skipped because the list was in use. */
			let pending = false
			/** Re-entrancy guard in case `installOrder` notifies listeners synchronously. */
			let applying = false
			let watch = null
			const hover = { hovering: false }

			/** Install the derived order for the current projection. */
			const apply = () => {
				const snapshot = model.getSnapshot()
				const items = Array.isArray(snapshot?.items) ? snapshot.items : []
				const byId = ctx.get('sessions')?.list?.getSnapshot?.()?.byId ?? {}
				const archivedSessionIds = Array.isArray(snapshot?.archivedSessionIds) ? snapshot.archivedSessionIds : []
				const archived = new Set(archivedSessionIds)

				const now = Date.now()
				for (const item of items) {
					if (seen.has(item.workspaceId)) continue
					seen.add(item.workspaceId)
					// Loading the page must not lift a Workspace that has merely
					// been empty all along, so only one appearing AFTER the first
					// snapshot earns the grace.
					if (seeded && rankedSessions(item, byId, archived).length === 0) {
						graceUntil.set(item.workspaceId, now + NEW_WORKSPACE_GRACE_MS)
					}
				}
				for (const [id, deadline] of graceUntil) {
					const item = items.find((candidate) => candidate.workspaceId === id)
					if (item === undefined || deadline <= now || rankedSessions(item, byId, archived).length > 0) {
						graceUntil.delete(id)
					}
				}
				seeded = true

				const ids = orderWorkspaceIds({
					items,
					byId,
					archivedSessionIds,
					graceIds: new Set(graceUntil.keys()),
				})
				if (ids.length > 0) {
					applying = true
					try {
						model.installOrder(ids)
					} finally {
						applying = false
					}
				}
			}

			const stopWatch = () => {
				if (watch === null) return
				globalThis.clearInterval?.(watch)
				watch = null
			}

			/** Apply a deferred order once the list is no longer in use. */
			const settle = () => {
				if (pending !== true || orderingFrozen(hover)) return
				pending = false
				stopWatch()
				apply()
			}

			/** A menu closing fires no pointer event, so a deferred order polls. */
			const startWatch = () => {
				if (watch !== null || typeof globalThis.setInterval !== 'function') return
				watch = globalThis.setInterval(settle, ORDERING_SETTLE_MS)
			}

			const recompute = () => {
				if (applying) return
				if (orderingFrozen(hover)) {
					pending = true
					startWatch()
					return
				}
				pending = false
				apply()
			}

			const disposers = []
			if (typeof model.subscribe === 'function') disposers.push(model.subscribe(recompute))
			const catalog = ctx.get('sessions')?.list
			if (typeof catalog?.subscribe === 'function') disposers.push(catalog.subscribe(recompute))

			const doc = globalThis.document
			const hoveringRow = (node) => typeof node?.closest === 'function' && node.closest('[data-row-key]') !== null
			let onPointerOver = null
			let onPointerOut = null
			if (typeof doc?.addEventListener === 'function') {
				onPointerOver = (event) => {
					if (hoveringRow(event.target) === hover.hovering) return
					hover.hovering = hoveringRow(event.target)
					if (!hover.hovering) settle()
				}
				onPointerOut = (event) => {
					const next = hoveringRow(event.relatedTarget)
					if (next === hover.hovering) return
					hover.hovering = next
					if (!next) settle()
				}
				doc.addEventListener('pointerover', onPointerOver, true)
				doc.addEventListener('pointerout', onPointerOut, true)
			}

			recompute()

			return () => {
				stopWatch()
				for (const dispose of disposers) {
					try {
						dispose?.()
					} catch (reason) {
						console.warn('dsh-session-hub: could not detach the Workspace ordering', reason)
					}
				}
				if (onPointerOver !== null) doc.removeEventListener('pointerover', onPointerOver, true)
				if (onPointerOut !== null) doc.removeEventListener('pointerout', onPointerOut, true)
			}
		}

		return {
			inject: ['slots', 'locale'],

			/**
			 * Register the styles, the dictionaries, the menu row, the
			 * confirmation dialog, and the Workspace ordering.
			 *
			 * @param ctx - the Client plugin context.
			 */
			apply(ctx) {
				const requestStore = createStore(null)
				const noticeStore = createStore(null)

				ctx.effect(() => {
					const existing = document.querySelector('style[data-dsh-session-hub]')
					if (existing !== null) return () => {}
					const tag = document.createElement('style')
					tag.setAttribute('data-dsh-session-hub', '')
					tag.textContent = CSS
					document.head.appendChild(tag)
					return () => { tag.remove() }
				}, 'dsh-session-hub: styles')

				ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'dsh-session-hub: dictionaries')

				// The row: closes the menu, then opens the confirmation dialog.
				ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
					name: 'sidebar.workspaces.session.menu.item',
					id: 'dsh-session-hub.delete',
					// 500 places it below the shipped archive row (400).
					order: 500,
					locale: NS,
					inject: () => ({
						requestDelete: (sessionId, displayTitle) => {
							requestStore.set({
								sessionId,
								displayTitle: typeof displayTitle === 'string' ? displayTitle : '',
								run: () => requestPurge(sessionId),
								inspect: () => requestInspect(sessionId),
							})
						},
					}),
				}, PurgeMenuItem))

				// The dialog: a separate entry, because the row unmounts with
				// the menu and `shell.overlay` receives no owner props.
				ctx.slots.inject('shell.overlay', () => ctx.slots.register({
					name: 'shell.overlay',
					id: 'dsh-session-hub.confirm',
					locale: NS,
					inject: () => ({
						requestStore,
						noticeStore,
						settle: (sessionId, result) => settleAfterDelete(ctx, sessionId, result),
					}),
				}, DeleteConfirmDialog))

				// Workspace ordering rides on two services that this plugin does
				// not declare as hard dependencies, so it waits for both instead
				// of assuming they are there at activation.
				const startOrdering = (scope) => {
					scope.effect(() => installWorkspaceOrdering(scope), 'dsh-session-hub: workspace order')
				}
				if (typeof ctx.inject === 'function') ctx.inject(['workspaces', 'sessions'], startOrdering)
				else startOrdering(ctx)
			},
		}
	},
})
