/**
 * dsh-session-hub — Client half.
 *
 * Adds one row to the bottom of a session row's "..." menu
 * (`sidebar.workspaces.session.menu.item`, order 500, after the shipped
 * archive row at 400) and one confirmation dialog.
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
	id: '@local/dsh-session-hub',
	factory(require) {
		const React = require('react')
		const h = React.createElement
		const { Fragment, useRef, useState, useSyncExternalStore, useLayoutEffect } = React

		/** Must equal the package name: the loader keys the factory by it. */
		const PLUGIN_ID = '@local/dsh-session-hub'

		/** Locale namespace for this package's own copy. */
		const NS = 'dshPurge'
		/** Host route (document-relative, so a mount prefix keeps working). */
		const DELETE_ROUTE = 'api/dsh-session-hub.delete'
		/** Host management route: the closed action set behind the settings UI. */
		const API_ROUTE = 'api/dsh-session-hub.api'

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

		/**
		 * Stable empty snapshot for the workspaces list.
		 *
		 * `useSyncExternalStore` compares snapshots by identity: returning a fresh
		 * `{ items: [], … }` literal from `getSnapshot` makes every render look
		 * like a change and re-renders forever (React error #185). One shared
		 * frozen object keeps the fallback referentially stable.
		 */
		const EMPTY_WORKSPACES_SNAPSHOT = Object.freeze({ items: [], phase: 'pending' })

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

		/** Folder glyph for workspace rows. */
		function FolderIcon() {
			return icon16([
				h('path', {
					key: 0,
					d: 'M1.5 4.2c0-.55.45-1 1-1h3.1c.3 0 .58.13.77.36l1 1.24h4.63c.55 0 1 .45 1 1v6c0 .55-.45 1-1 1h-9.5c-.55 0-1-.45-1-1V4.2z',
					stroke: 'currentColor',
				}),
			])
		}

		/** Plus glyph for the add-workspace row. */
		function PlusIcon() {
			return icon16([
				h('path', { key: 0, d: 'M8 3v10', stroke: 'currentColor' }),
				h('path', { key: 1, d: 'M3 8h10', stroke: 'currentColor' }),
			])
		}

		/** Slashed-circle glyph: a workspace-less session. */
		function NoWorkspaceIcon() {
			return icon16([
				h('path', { key: 0, d: 'M8 1.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13z', stroke: 'currentColor' }),
				h('path', { key: 1, d: 'M3.6 12.4l8.8-8.8', stroke: 'currentColor' }),
			])
		}

		/** Check glyph for the selected workspace row. */
		function CheckIcon() {
			return icon16([
				h('path', { key: 0, d: 'M3 8.5l3.2 3.2L13 5', stroke: 'currentColor' }),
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
		function DeleteConfirmForm({ request, requestStore, noticeStore, settle, t }) {
			const [deleting, setDeleting] = useState(false)
			const [error, setError] = useState(null)
			const close = () => {
				// Not cancellable while the deletion is in flight.
				if (deleting) return
				requestStore.set(null)
			}
			const confirm = () => {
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
					h(PurgeButton, { danger: true, disabled: deleting, onClick: confirm }, t('confirm.action'))),
			},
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
.dshsessionhub-error {
  color: var(--dshsessionhub-error, var(--dsw-alias-state-error-primary));
  margin-top: 8px; font-size: 12px; line-height: 18px;
}
.dshsessionhub-settings {
  display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 8px 0;
}
.dshsessionhub-settings-title {
  font-size: 14px; line-height: 20px; color: var(--dsw-alias-label-primary);
}
.dshsessionhub-settings-desc {
  font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary);
}
.dshsessionhub-settings-controls {
  display: flex; align-items: center; gap: 8px; min-width: 0;
}
.dshsessionhub-settings-input {
  box-sizing: border-box; flex: 1; min-width: 0; height: 36px; padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent; color: var(--dsw-alias-label-primary);
  font-size: 13px; line-height: 20px;
}
.dshsessionhub-settings-input:focus {
  outline: none;
  border-color: var(--dsw-alias-border-l5, var(--dsw-alias-border-l3));
}
.dshsessionhub-settings-input::placeholder {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dshsessionhub-menu {
  box-sizing: border-box; position: fixed; z-index: 1000;
  display: flex; flex-direction: column; min-width: 0; padding: 4px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-surface-primary, var(--dsw-alias-bg-primary, #1a1a1a));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  max-height: 60vh; overflow-y: auto;
}
.dshsessionhub-menu-item {
  box-sizing: border-box; display: flex; align-items: center; gap: 8px;
  width: 100%; padding: 8px 10px; border: 0; border-radius: 8px;
  cursor: pointer; background: transparent; text-align: left;
  font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary);
}
.dshsessionhub-menu-item:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshsessionhub-menu-item:disabled { cursor: not-allowed; opacity: 0.4; }
.dshsessionhub-menu-icon { display: inline-flex; flex: none; color: var(--dsw-alias-label-secondary); }
.dshsessionhub-menu-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshsessionhub-menu-check { display: inline-flex; flex: none; color: var(--dsw-alias-state-success-primary, var(--dsw-alias-label-primary)); }
.dshsessionhub-menu-separator { height: 0.5px; margin: 4px 6px; background: var(--dsw-alias-border-l3); flex: none; }
.dshsessionhub-menu-status {
  margin: 4px 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary);
}
.dshsessionhub-composer {
  display: flex; flex-direction: column; gap: 8px; min-width: 0;
  padding: 12px; border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-surface-primary, transparent);
}
.dshsessionhub-composer-textarea {
  box-sizing: border-box; width: 100%; min-height: 72px; max-height: 240px;
  padding: 8px 10px; resize: vertical;
  border: 0; background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 14px; line-height: 22px;
}
.dshsessionhub-composer-textarea:focus { outline: none; }
.dshsessionhub-composer-textarea::placeholder {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dshsessionhub-composer-row {
  display: flex; align-items: center; gap: 8px; min-width: 0;
}
.dshsessionhub-composer-select {
  box-sizing: border-box; max-width: 220px; height: 32px; padding: 0 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: 8px; background: transparent;
  color: var(--dsw-alias-label-secondary); font-size: 12px;
}
.dshsessionhub-composer-spacer { flex: 1 1 auto; }
.dshsessionhub-composer-send {
  border: 0; border-radius: 8px; cursor: pointer; height: 32px; padding: 0 14px;
  font-size: 13px; color: var(--dsw-alias-label-primary, #fff);
  background: var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary));
}
.dshsessionhub-composer-send:disabled { cursor: not-allowed; opacity: 0.4; }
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
				'notice.title': '记录已删除，但这一行还在',
				'notice.desc': '对话记录、工作区数据与文件快照已被彻底清除，无法恢复。',
				'notice.detail': '这个会话当前还在 DSH 进程里运行着，所以它的条目会被重新列出来，直到重启 DSH 才会消失。重启后就不会再出现了。',
				'notice.action': '知道了',
				'cancel': '取消',
				'close': '关闭',
				'projectless.title': '无项目会话',
				'projectless.desc': '为没有工作区的会话指定默认存储路径；发送第一句话时会在其中按「日期/会话名」自动建立目录。留空＝功能关闭。',
				'projectless.browse': '浏览…',
				'projectless.save': '保存',
				'projectless.saving': '保存中…',
				'projectless.saved': '已保存',
				'projectless.off': '未设置（功能关闭）',
				'projectless.pickUnavailable': '此环境没有目录选择器，请直接输入路径',
				'picker.loading': '工作区列表加载中…',
				'picker.empty': '还没有工作区',
				'picker.add': '添加工作区…',
				'picker.projectless': '无工作区',
				'picker.projectlessBusy': '正在创建会话…',
				'picker.projectlessOff': '先在设置里配置默认存储路径',
				'picker.defaultName': '工作区',
				'picker.failedPrefix': '失败：',
				'picker.degraded': '菜单已降级：工作区切换暂不可用',
				'picker.needRoot': '先在设置里配置无项目默认存储路径。',
				'picker.createFailed': '会话创建失败。',
				'picker.pickUnavailable': '此环境没有目录选择器。',
				'picker.workspaceCreateFailed': '工作区创建失败。',
				'composer.placeholder': '向无项目会话发送第一句话…',
				'composer.send': '发送',
				'composer.sending': '正在创建会话…',
				'composer.empty': '先输入第一句话。',
				'composer.model': '模型',
				'composer.noRoot': '找不到会话所属的无项目根目录，请重新从菜单进入。',
			},
			en: {
				'menu.deleteSession': 'Delete session',
				'menu.deleteArchived': 'Delete archive',
				'confirm.title': 'Permanently delete this session?',
				'confirm.desc': 'The conversation log, workspace records, cache and file snapshots for “{title}” will be destroyed. This cannot be undone.',
				'confirm.action': 'Delete',
				'confirm.pending': 'Deleting…',
				'notice.title': 'Records deleted, but the row is still there',
				'notice.desc': 'The conversation log, workspace data and file snapshots were destroyed. This cannot be undone.',
				'notice.detail': 'This session is still held by the running DSH process, so its row keeps being listed and will only disappear after you restart DSH.',
				'notice.action': 'Got it',
				'cancel': 'Cancel',
				'close': 'Close',
				'projectless.title': 'Projectless sessions',
				'projectless.desc': 'Pick a default storage path for workspace-less sessions; the first send creates "<date>/<topic>" inside it. Empty = the feature is off.',
				'projectless.browse': 'Browse…',
				'projectless.save': 'Save',
				'projectless.saving': 'Saving…',
				'projectless.saved': 'Saved',
				'projectless.off': 'Not set (feature off)',
				'projectless.pickUnavailable': 'No directory picker in this environment; type the path instead',
				'picker.loading': 'Loading workspaces…',
				'picker.empty': 'No workspaces yet',
				'picker.add': 'Add workspace…',
				'picker.projectless': 'No workspace',
				'picker.projectlessBusy': 'Creating session…',
				'picker.projectlessOff': 'Configure the default storage path in Settings first',
				'picker.defaultName': 'Workspace',
				'picker.failedPrefix': 'Failed: ',
				'picker.degraded': 'Menu degraded: workspace switching is unavailable',
				'picker.needRoot': 'Configure the projectless storage path in Settings first.',
				'picker.createFailed': 'Session creation failed.',
				'picker.pickUnavailable': 'No directory picker in this environment.',
				'picker.workspaceCreateFailed': 'Workspace creation failed.',
				'composer.placeholder': 'Send the first message to a workspace-less session…',
				'composer.send': 'Send',
				'composer.sending': 'Creating session…',
				'composer.empty': 'Type the first message first.',
				'composer.model': 'Model',
				'composer.noRoot': 'Cannot tell which projectless root owns this session; re-enter from the menu.',
			},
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
			let response
			try {
				response = await fetch(DELETE_ROUTE, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ sessionId }),
				})
			} catch (reason) {
				throw new Error('无法连接到 Harness 主进程：' + String(reason?.message ?? reason))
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
			const archived = new Set(serviceOrNull(ctx, 'workspaces', 'list')?.list?.getSnapshot?.()?.archivedSessionIds ?? [])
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
				const sessions = serviceOrNull(ctx, 'sessions', 'list')
				const uiWorkspace = serviceOrNull(ctx, 'uiWorkspace', 'openSession')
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
			return serviceOrNull(ctx, 'sessions', 'list')?.list?.getSnapshot?.()?.byId?.[sessionId] === undefined
		}

		/**
		 * POST one management body to the multiplexed management route. Same
		 * Connection fence as `requestPurge`, same document-relative base.
		 *
		 * @param body - the action name and its validated fields.
		 * @returns the Host's `{ok: true, ...}` payload.
		 * @throws with the Host's own message on refusal.
		 */
		async function postApi(body) {
			let response
			try {
				response = await fetch(API_ROUTE, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				})
			} catch (reason) {
				throw new Error('无法连接到 Harness 主进程：' + String(reason?.message ?? reason))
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
				: `请求失败（HTTP ${response.status}）`
			throw new Error(message)
		}

		/**
		 * Report a Client-side failure to the Host so it outlives the process.
		 *
		 * The browser half has no filesystem, and the boot screen prints only
		 * the entry state — never the error text — so a throw in `apply` leaves
		 * nothing to diagnose. Posting it through the management route is the
		 * one channel that reaches disk (`<dsh home>/session-hub/client-errors.log`).
		 *
		 * Never throws: a failing report must not become a second failure.
		 *
		 * @param where - short label naming the failing step.
		 * @param error - whatever was thrown.
		 */
		/**
		 * Resolve a composed service by its registered name, or null.
		 *
		 * `ctx.get()` itself only looks the name up in the service store, so the
		 * call does not need the name to be declared in `inject`. What DOES throw
		 * is reading a namespace child off the result: the Client context wraps
		 * every service value in a traceable proxy whose `get` trap rewrites
		 * `remote.directoryPicker` into the FLAT service name `remote.directoryPicker`
		 * and then re-reads it through the inject gate. Optional chaining cannot
		 * stop that, because the throw happens inside the property read itself.
		 *
		 * So callers use `subService()` below for namespaced children, and this
		 * one for names the composition registers at the top level.
		 *
		 * @param ctx - the Client plugin context.
		 * @param name - the registered service name.
		 * @param probeKey - one key the service is expected to expose.
		 * @returns the service, or null when it is absent or gated.
		 */
		function serviceOrNull(ctx, name, probeKey) {
			try {
				const service = ctx.get(name)
				if (service === null || service === undefined) return null
				if (probeKey !== undefined) void service[probeKey]
				return service
			} catch {
				return null
			}
		}

		/**
		 * Read a namespaced service child (`parent.child`), whichever way the
		 * composition exposes it.
		 *
		 * The flat name (`remote.directoryPicker`) is a real entry in the service
		 * store, so resolving it directly never trips the inject gate. Walking
		 * the parent (`ctx.get('remote').directoryPicker`) does. Try the flat
		 * name first and only then fall back to the parent object, which is the
		 * shape a differently-composed build may expose.
		 *
		 * @param ctx - the Client plugin context.
		 * @param parent - the parent namespace name.
		 * @param child - the child key.
		 * @returns the child service, or null when neither route yields one.
		 */
		function subService(ctx, parent, child) {
			const flat = serviceOrNull(ctx, `${parent}.${child}`)
			if (flat !== null) return flat
			const container = serviceOrNull(ctx, parent)
			if (container !== null) {
				try {
					const nested = container[child]
					if (nested !== null && nested !== undefined) return nested
				} catch {
					// The traceable proxy refused the rewrite; try the raw property.
				}
			}
			// Last resort: a composition (or a test harness) that exposes the
			// namespace as a plain context property instead of a service.
			try {
				return ctx?.[parent]?.[child] ?? null
			} catch {
				return null
			}
		}

		function reportClientFailure(where, error) {
			const message = String(error?.message ?? error)
			const stack = typeof error?.stack === 'string' ? error.stack : ''
			try {
				console.error('[dsh-session-hub] ' + where, error)
			} catch {
				// A hostile console is not worth failing over.
			}
			try {
				void fetch(API_ROUTE, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						action: 'client-error',
						where,
						message,
						stack,
						ua: typeof navigator === 'undefined' ? '' : navigator.userAgent,
					}),
				}).catch(() => {})
			} catch {
				// Same here: fire-and-forget by design.
			}
		}

		/**
		 * The General-settings row: the projectless root (empty = feature off).
		 *
		 * A plain controlled input plus the harness directory picker, saved
		 * through the management route. The picker is optional: where the
		 * remote namespace is not composed, the browse button disables itself
		 * and the input still works — a missing capability must not take the
		 * whole setting down.
		 *
		 * @param props.t - the locale translator for this namespace.
		 * @param props.api - the management POST helper.
		 * @param props.picker - `() => Promise<string|null>` or null.
		 * @returns the row.
		 */
		function ProjectlessSettingsRow({ t, api, picker, onSaved }) {
			const [draft, setDraft] = useState('')
			const [loaded, setLoaded] = useState(false)
			const [saving, setSaving] = useState(false)
			const [notice, setNotice] = useState('')
			const [error, setError] = useState('')

			useLayoutEffect(() => {
				let alive = true
				api({ action: 'settings' }).then((payload) => {
					if (!alive) return
					const root = payload?.settings?.projectlessRoot
					if (typeof root === 'string') setDraft(root)
					setLoaded(true)
				}).catch((reason) => {
					if (!alive) return
					setError(String(reason?.message ?? reason))
					setLoaded(true)
				})
				return () => { alive = false }
			}, [api])

			const save = async () => {
				setSaving(true)
				setNotice('')
				setError('')
				try {
					const payload = await api({ action: 'settings', projectlessRoot: draft.trim() })
					if (typeof payload?.settings?.projectlessRoot === 'string') setDraft(payload.settings.projectlessRoot)
					setNotice(t('projectless.saved'))
					// A saved root must reach the composer's match list immediately.
					if (typeof onSaved === 'function') onSaved()
				} catch (reason) {
					setError(String(reason?.message ?? reason))
				} finally {
					setSaving(false)
				}
			}

			const browse = async () => {
				setNotice('')
				setError('')
				try {
					const picked = await picker()
					if (typeof picked === 'string' && picked !== '') setDraft(picked)
				} catch (reason) {
					setError(String(reason?.message ?? reason))
				}
			}

			return h('div', { className: 'dshsessionhub-settings' },
				h('div', { className: 'dshsessionhub-settings-title' }, t('projectless.title')),
				h('div', { className: 'dshsessionhub-settings-desc' }, t('projectless.desc')),
				h('div', { className: 'dshsessionhub-settings-controls' },
					h('input', {
						className: 'dshsessionhub-settings-input',
						value: draft,
						placeholder: t('projectless.off'),
						spellCheck: false,
						onChange: (event) => { setDraft(event.target.value); setNotice('') },
					}),
					h('button', {
						className: 'dshsessionhub-button',
						disabled: typeof picker !== 'function',
						title: typeof picker === 'function' ? undefined : t('projectless.pickUnavailable'),
						onClick: () => { void browse() },
					}, t('projectless.browse')),
					h('button', {
						className: 'dshsessionhub-button',
						disabled: saving || !loaded,
						onClick: () => { void save() },
					}, saving ? t('projectless.saving') : t('projectless.save')),
				),
				error !== '' && h('div', { className: 'dshsessionhub-error' }, error),
				error === '' && notice !== '' && h('div', { className: 'dshsessionhub-status' }, notice),
			)
		}

		/** The local calendar date as `YYYY-MM-DD` (mirrors the Host half). */
		function localDateString(now = new Date()) {
			const month = String(now.getMonth() + 1).padStart(2, '0')
			const day = String(now.getDate()).padStart(2, '0')
			return `${now.getFullYear()}-${month}-${day}`
		}

		/**
		 * Start one projectless session.
		 *
		 * Creates (or reuses — the Host's create reuses a same-cwd blank) the
		 * day's blank stub bound to `<root>/<date>` and opens it. The first-send
		 * interception lives in the composer seat; this only gets the user into
		 * a typeable, workspace-less blank page.
		 *
		 * @param ctx - the Client plugin context.
		 * @returns the stub's session id.
		 * @throws with a user-facing message when the feature is off or the
		 *   creation fails.
		 */
		async function startProjectlessSession(ctx) {
			const { settings } = await postApi({ action: 'settings' })
			const root = typeof settings?.projectlessRoot === 'string' ? settings.projectlessRoot : ''
			if (root === '') throw new Error('先在设置里配置无项目默认存储路径。')
			const cwd = `${root.replace(/[\\/]+$/, '')}\\${localDateString()}`
			// The shipped `create` returns the remote ENVELOPE `{ok, value:{sessionId}}`
			// (dsh-api-session-controller/lib/client.js:3321-3358) and merges the
			// sidebar placeholder row itself — creating through the raw remote here
			// would skip that merge and strand the row until the next refresh.
			const sessions = serviceOrNull(ctx, 'sessions', 'list')
			const result = await sessions?.create?.({ cwd })
			if (!result?.ok) throw new Error(result?.error?.message ?? '会话创建失败。')
			const sessionId = result.value?.sessionId
			if (typeof sessionId !== 'string' || sessionId === '') throw new Error('会话创建失败。')
			await serviceOrNull(ctx, 'uiWorkspace', 'openSession')?.openSession?.(sessionId)
			return sessionId
		}

		/**
		 * The workspace pick menu, re-owned.
		 *
		 * The hero keeps rendering its own chip and passes this seat only the
		 * OPEN menu (`{open, anchorRef, selectedId, onPick, onClose}`), so the
		 * takeover is narrower than it looks: workspace rows delegate to the
		 * handed-in `onPick` unchanged, add-workspace goes through the official
		 * remotes (`directoryPicker.pick` + `workspaces.create`), and the new
		 * 【无工作区】 row starts the projectless flow. No function
		 * fingerprints, no core overwrites — and if the owner's prop shape ever
		 * changes, the workspace rows stop delegating while the projectless row
		 * keeps working (the fuse).
		 *
		 * @param props.open - whether the hero wants the menu visible.
		 * @param props.anchorRef - the chip element, for positioning.
		 * @param props.selectedId - the currently attached workspace id.
		 * @param props.onPick - the owner's own pick callback.
		 * @param props.onClose - the owner's close callback.
		 * @param props.t - the locale translator.
		 * @param props.workspaces - the `workspaces` service (may be absent).
		 * @param props.api - the management POST helper.
		 * @param props.onProjectless - starts the projectless flow.
		 * @param props.createAndPick - creates a workspace from a picked folder.
		 * @returns the menu, or null when closed.
		 */
		function ProjectlessWorkspaceMenu(props) {
			const { open, anchorRef, selectedId, onPick, onClose, t, workspaces, api, onProjectless, createAndPick } = props
			const list = workspaces?.list
			const snapshot = useSyncExternalStore(
				(callback) => list?.subscribe?.(callback) ?? (() => {}),
				() => list?.getSnapshot?.() ?? EMPTY_WORKSPACES_SNAPSHOT,
			)
			const [status, setStatus] = useState('')
			const [busy, setBusy] = useState(false)
			const [rootConfigured, setRootConfigured] = useState(false)

			useLayoutEffect(() => {
				if (open !== true) return undefined
				let alive = true
				api({ action: 'settings' }).then((payload) => {
					if (!alive) return
					setRootConfigured(typeof payload?.settings?.projectlessRoot === 'string'
						&& payload.settings.projectlessRoot !== '')
				}).catch(() => { /* the row still renders; the row itself reports faults */ })
				return () => { alive = false }
			}, [open, api])

			useLayoutEffect(() => {
				if (open !== true) return undefined
				const onKey = (event) => {
					if (event.key === 'Escape') onClose?.()
				}
				const onDown = (event) => {
					const anchor = anchorRef?.current
					if (anchor?.contains?.(event.target) === true) return
					const panel = document.querySelector('[data-dshsessionhub-menu]')
					if (panel?.contains?.(event.target) === true) return
					onClose?.()
				}
				document.addEventListener('keydown', onKey)
				document.addEventListener('pointerdown', onDown, true)
				return () => {
					document.removeEventListener('keydown', onKey)
					document.removeEventListener('pointerdown', onDown, true)
				}
			}, [open, onClose, anchorRef])

			if (open !== true) return null

			// The fuse: a workspace row needs the owner's pick callback. If a
			// future host changes the prop shape, those rows disable themselves
			// while the projectless and add rows — which use only official
			// remotes — keep working.
			const safePick = typeof onPick === 'function'
			const items = Array.isArray(snapshot?.items) ? snapshot.items : []
			const pending = snapshot?.phase !== 'ready'
			const rect = anchorRef?.current?.getBoundingClientRect?.() ?? null
			const style = {
				position: 'fixed',
				left: rect?.left ?? 24,
				top: (rect?.bottom ?? 24) + 4,
				minWidth: Math.max(rect?.width ?? 0, 220),
			}

			const run = async (action) => {
				if (busy) return
				setBusy(true)
				setStatus('')
				try {
					const picked = await action()
					if (picked === false) return
					if (typeof picked === 'string' && safePick) onPick(picked)
					onClose?.()
				} catch (reason) {
					setStatus(`${t('picker.failedPrefix')}${String(reason?.message ?? reason)}`)
				} finally {
					setBusy(false)
				}
			}

			return h('div', {
				className: 'dshsessionhub-menu',
				style,
				role: 'menu',
				'data-dshsessionhub-menu': '',
			},
				pending && h('div', { className: 'dshsessionhub-menu-status', role: 'status' }, t('picker.loading')),
				!pending && items.length === 0 && h('div', { className: 'dshsessionhub-menu-status' }, t('picker.empty')),
				items.map((workspace) => h('button', {
					key: workspace.workspaceId,
					className: 'dshsessionhub-menu-item',
					role: 'menuitem',
					type: 'button',
					disabled: busy || !safePick,
					title: safePick ? undefined : t('picker.degraded'),
					onClick: () => {
						if (!safePick) return
						onPick(workspace.workspaceId)
						onClose?.()
					},
				},
					h('span', { className: 'dshsessionhub-menu-icon' }, FolderIcon()),
					h('span', { className: 'dshsessionhub-menu-label' },
						typeof workspace.title === 'string' && workspace.title !== ''
							? workspace.title
							: t('picker.defaultName')),
					workspace.workspaceId === selectedId && h('span', { className: 'dshsessionhub-menu-check' }, CheckIcon()),
				)),
				h('div', { className: 'dshsessionhub-menu-separator', role: 'separator' }),
				h('button', {
					className: 'dshsessionhub-menu-item',
					role: 'menuitem',
					type: 'button',
					disabled: busy || rootConfigured !== true,
					title: rootConfigured === true ? undefined : t('picker.projectlessOff'),
					onClick: () => { void run(() => onProjectless()) },
				},
					h('span', { className: 'dshsessionhub-menu-icon' }, NoWorkspaceIcon()),
					h('span', { className: 'dshsessionhub-menu-label' },
						busy ? t('picker.projectlessBusy') : t('picker.projectless')),
				),
				h('div', { className: 'dshsessionhub-menu-separator', role: 'separator' }),
				h('button', {
					className: 'dshsessionhub-menu-item',
					role: 'menuitem',
					type: 'button',
					disabled: busy || typeof createAndPick !== 'function',
					onClick: () => { void run(() => createAndPick()) },
				},
					h('span', { className: 'dshsessionhub-menu-icon' }, PlusIcon()),
					h('span', { className: 'dshsessionhub-menu-label' }, t('picker.add')),
				),
				status !== '' && h('div', { className: 'dshsessionhub-menu-status dshsessionhub-error' }, status),
			)
		}

		/**
		 * Derive the topic, create the dated directory, create the real session,
		 * pin its title, and send the first message into it.
		 *
		 * Every step is an OFFICIAL remote (verify report 4f18bbb5): the topic
		 * comes from the harness title service through the management route; the
		 * directory via the management route; the session via the injected
		 * `sessions` service (the remote ENVELOPE `{ok, value:{sessionId}}`); the
		 * title via `sessions.using(...).rename` — a rename writes
		 * `source: {kind: 'user'}`, and the automatic titler yields to a
		 * user-renamed session, so the name is pinned permanently; the message
		 * via `binding.session.prompt`. No conversation-internal draft objects.
		 *
		 * @param api - the management POST helper (injected, test-substitutable).
		 * @param ctx - the Client plugin context.
		 * @param text - the first message's text (non-empty).
		 * @param model - the selected `{provider, model}` or null for default.
		 * @returns `{ sessionId }` on full success.
		 * @throws when a non-degradable step fails; the text stays in the box.
		 */
		async function sendFirstProjectlessMessage(api, ctx, text, model) {
			// 1. Topic (degradable): provider failure falls back server-side.
			const prepared = await api({
				action: 'projectlessPrepareTopic',
				text,
				...(model !== null ? { route: model } : {}),
			})
			const topic = typeof prepared?.title === 'string' && prepared.title !== '' ? prepared.title : '未命名会话'
			// 2. Root + directory (the root setting may have changed since entry).
			const { settings } = await api({ action: 'settings' })
			const root = typeof settings?.projectlessRoot === 'string' ? settings.projectlessRoot : ''
			if (root === '') throw new Error('先在设置里配置无项目默认存储路径。')
			const createdDir = await api({ action: 'projectlessCreateDirectory', root, topic })
			const dir = createdDir?.dir
			if (typeof dir !== 'string' || dir === '') throw new Error('目录创建失败。')
			// 3. The real session, cwd = the topic directory.
			const sessions = serviceOrNull(ctx, 'sessions', 'list')
			const result = await sessions?.create?.({ cwd: dir })
			if (!result?.ok) throw new Error(result?.error?.message ?? '会话创建失败。')
			const sessionId = result.value?.sessionId
			if (typeof sessionId !== 'string') throw new Error('会话创建失败。')
			// 4. Pin the title (user pin; the automatic titler defers to it).
			const rename = await sessions.using(sessionId, { source: 'projectlessFirstSend' }, (reference) => {
				return reference.binding.session.rename(topic)
			})
			if (!rename?.ok) throw new Error(rename?.error?.message ?? '标题设置失败。')
			// 5. The first message through the official prompt remote.
			const sent = await sessions.using(sessionId, { source: 'projectlessFirstSend' }, (reference) => {
				return reference.binding.session.prompt(
					[{ type: 'text', text }],
					'queue',
				)
			})
			if (!sent?.ok) throw new Error(sent?.error?.message ?? '消息发送失败。')
			return { sessionId, dir, topic }
		}

		/**
		 * Whether an Enter keydown means "send".
		 *
		 * A composition session's Enter belongs to the IME (`isComposing`, or
		 * the legacy `keyCode` 229 some IMEs fire), and Shift+Enter is the
		 * newline gesture. Table-tested; the composer's onKeyDown defers here.
		 *
		 * @param event - the React keyboard event.
		 * @returns whether the composer should send now.
		 */
		function meansSendOnEnter(event) {
			if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return false
			return event.key === 'Enter' && !event.shiftKey
		}

		/**
		 * The composer seat for a workspace-less blank stub.
		 *
		 * `conversation.composer` is a chain: the owner hands every occupant
		 * `{sessionId, session, pendingInteraction}` and renders the first
		 * occupant whose `select` returns truthy. Native occupants only claim
		 * pending approvals/questions, so on a stub this seat is the sole claimant.
		 * The select condition mirrors the stub's exact shape — a blank session,
		 * never attached to a workspace, whose cwd lies under a known root.
		 *
		 * @param props.sessionId - the current session id.
		 * @param props.session - the client session snapshot.
		 * @param props.t - the locale translator.
		 * @param props.api - the management POST helper.
		 * @param props.ctx - the plugin context, for the official remotes.
		 * @param props.isRootKnown - `(cwd) => boolean` from the injected service.
		 * @returns the mini composer, or null to decline the seat.
		 */
		function ProjectlessComposer(props) {
			const { sessionId, session, t, api, ctx, isRootKnown } = props
			// The draft text: plain local state in production. A store can be
			// injected (the same pattern the confirmation dialog uses) so tests
			// can drive the full send loop — production never passes one, and
			// the two paths are behaviourally identical.
			const textStore = props.textStore ?? null
			const [typed, setTyped] = useState('')
			const text = textStore !== null ? textStore.getSnapshot() : typed
			const updateText = (next) => {
				if (textStore !== null) textStore.set(next)
				else setTyped(next)
			}
			const [sending, setSending] = useState(false)
			const errorStore = props.errorStore ?? null
			const [typedError, setTypedError] = useState('')
			const error = errorStore !== null ? errorStore.getSnapshot() : typedError
			const showError = (message) => {
				if (errorStore !== null) errorStore.set(message)
				else setTypedError(message)
			}
			const clearError = () => showError('')
			const [models, setModels] = useState([])
			const [modelId, setModelId] = useState('')

			useLayoutEffect(() => {
				let alive = true
				subService(ctx, 'remote', 'session')?.modelCatalog?.()?.then?.((response) => {
					if (!alive) return
					if (response?.ok !== true) return
					const flat = []
					for (const group of response.value.groups) {
						for (const model of group.models) {
							flat.push({ provider: group.id, model: model.id, name: model.name })
						}
					}
					setModels(flat)
					const fallback = response.value.default
					if (fallback !== undefined) {
						setModelId(JSON.stringify([fallback.provider, fallback.model]))
					}
				}).catch(() => { /* the send still works with the default model */ })
				return () => { alive = false }
			}, [ctx])

			const send = async () => {
				if (sending) return
				const body = text.trim()
				if (body === '') { showError(t('composer.empty')); return }
				const cwd = typeof session?.cwd === 'string' ? session.cwd : undefined
				if (typeof cwd !== 'string' || typeof isRootKnown !== 'function' || !isRootKnown(cwd)) {
					showError(t('composer.noRoot'))
					return
				}
				const parsedModel = modelId === '' ? null : (() => {
					try {
						const [provider, model] = JSON.parse(modelId)
						return typeof provider === 'string' && typeof model === 'string' ? { provider, model } : null
					} catch { return null }
				})()
				setSending(true)
				clearError()
				try {
					const outcome = await sendFirstProjectlessMessage(api, ctx, body, parsedModel)
					// The stub has served its purpose: the real session exists, the
					// directory is named, the message lives in the real session.
					// Retire the stub through the plugin's own delete endpoint, then
					// navigate to the real session. Failure of either cleanup step
					// must not undo the send — the chat itself succeeded.
					try {
						await api({ action: 'delete', sessionId })
					} catch { /* the stale row reaps itself on a later click */ }
					updateText('')
					await serviceOrNull(ctx, 'uiWorkspace', 'openSession')?.openSession?.(outcome.sessionId)
				} catch (reason) {
					// The draft SURVIVES a failed send: the user's first words are
					// the most expensive thing on this screen to lose.
					showError(String(reason?.message ?? reason))
				} finally {
					setSending(false)
				}
			}

			const onKeyDown = (event) => {
				if (!meansSendOnEnter(event)) return
				event.preventDefault()
				void send()
			}

			return h('div', { className: 'dshsessionhub-composer' },
				h('textarea', {
					className: 'dshsessionhub-composer-textarea',
					value: text,
					placeholder: sending ? t('composer.sending') : t('composer.placeholder'),
					disabled: sending,
					onChange: (event) => { updateText(event.target.value); clearError() },
					onKeyDown,
				}),
				h('div', { className: 'dshsessionhub-composer-row' },
					models.length > 0 && h('select', {
						className: 'dshsessionhub-composer-select',
						value: modelId,
						disabled: sending,
						onChange: (event) => { setModelId(event.target.value) },
					},
						models.map((model) => h('option', {
							key: `${model.provider}:${model.model}`,
							value: JSON.stringify([model.provider, model.model]),
						}, model.name)),
					),
					h('span', { className: 'dshsessionhub-composer-spacer' }),
					h('button', {
						className: 'dshsessionhub-composer-send',
						disabled: sending,
						onClick: () => { void send() },
					}, sending ? t('composer.sending') : t('composer.send')),
				),
				error !== '' && h('div', { className: 'dshsessionhub-error' }, error),
			)
		}

		return {
			inject: ['slots', 'locale'],

			/**
			 * Register the styles, the dictionaries, the menu row, and the
			 * confirmation dialog.
			 *
			 * @param ctx - the Client plugin context.
			 */
			apply(ctx) {
				try {
					const requestStore = createStore(null)
					const noticeStore = createStore(null)

					/**
					 * Inject one seat with its failure contained.
					 *
					 * A seat another entry already owns makes `slots.inject` throw.
					 * Escaping it used to fail this whole Client entry, which the boot
					 * screen reports only as `failed` — DSH then refuses to start.
					 */
					const safeInject = (seat, factory) => {
						try {
							ctx.slots.inject(seat, factory)
						} catch (error) {
							reportClientFailure(`slot ${seat}`, error)
						}
					}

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
					safeInject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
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
								})
							},
						}),
					}, PurgeMenuItem))

					// The dialog: a separate entry, because the row unmounts with
					// the menu and `shell.overlay` receives no owner props.
					safeInject('shell.overlay', () => ctx.slots.register({
						name: 'shell.overlay',
						id: 'dsh-session-hub.confirm',
						locale: NS,
						inject: () => ({
							requestStore,
							noticeStore,
							settle: (sessionId, result) => settleAfterDelete(ctx, sessionId, result),
						}),
					}, DeleteConfirmDialog))

					// The General-settings row: the projectless root. The directory
					// picker is a capability probe, not a requirement — where the
					// remote namespace is not composed the row degrades to manual
					// input instead of disappearing.
					const directoryPickerPick = subService(ctx, 'remote', 'directoryPicker')?.pick
						?? null
					safeInject('settings.general.item', () => ctx.slots.register({
						name: 'settings.general.item',
						id: 'dsh-session-hub.projectless',
						order: 700,
						locale: NS,
						inject: () => ({ api: postApi, picker: directoryPickerPick, onSaved: refreshRoots }),
					}, ProjectlessSettingsRow))

					// The workspace pick menu: re-owned so the native menu gains a
					// 【无工作区】 row. `priority: -1` shadows the shipped occupant
					// (the upstream plugin's proven precedent for this exact seat).
					const workspacesService = serviceOrNull(ctx, 'workspaces', 'list')
					const directoryPicker = subService(ctx, 'remote', 'directoryPicker')
					const remoteWorkspaces = subService(ctx, 'remote', 'workspaces')
					// The known-root list the composer select matches against: the
					// current root plus its history (leftover stubs stay typeable
					// after a root change). Kept in a shared store so a settings save
					// or a menu open refreshes what the select sees — never a stale
					// one-shot copy.
					const rootsStore = createStore([])
					const refreshRoots = () => {
						postApi({ action: 'settings' }).then((payload) => {
							const roots = [
								payload?.settings?.projectlessRoot,
								...(Array.isArray(payload?.settings?.projectlessRoots)
									? payload.settings.projectlessRoots
									: []),
							]
							rootsStore.set(roots.filter((root) => typeof root === 'string' && root !== ''))
						}).catch(() => { /* the select simply declines until known */ })
					}
					refreshRoots()
					const isPathInsideRoot = (root, child) => {
						const base = root.endsWith('\\') || root.endsWith('/') ? root : `${root}\\`
						return child.startsWith(base)
							|| child.toLowerCase().startsWith(base.toLowerCase())
					}
					safeInject('conversation.hero.workspace', () => ctx.slots.register({
						name: 'conversation.hero.workspace',
						id: 'dsh-session-hub.picker',
						priority: -1,
						locale: NS,
						inject: () => ({
							workspaces: workspacesService,
							api: postApi,
							onProjectless: () => startProjectlessSession(ctx),
							createAndPick: async () => {
								const pick = directoryPicker?.pick
								if (typeof pick !== 'function') throw new Error('此环境没有目录选择器。')
								const path = await pick()
								if (typeof path !== 'string' || path === '') return false
								const created = await remoteWorkspaces?.create?.({ path })
								const workspaceId = created?.workspaceId
								if (typeof workspaceId !== 'string') throw new Error('工作区创建失败。')
								return workspaceId
							},
						}),
					}, ProjectlessWorkspaceMenu))

					// The composer seat: only claims the workspace-less blank stub.
					// The chain owner hands `{sessionId, session, pendingInteraction}`;
					// native occupants claim approvals/questions only, so a stub with
					// no pending interaction falls through to this seat.
					safeInject('conversation.composer', () => ctx.slots.register({
						name: 'conversation.composer',
						id: 'dsh-session-hub.composer',
						priority: 10,
						locale: NS,
						select: ({ session }) => {
							const cwd = session?.cwd
							if (session?.blank !== true) return null
							if (typeof cwd !== 'string') return null
							return rootsStore.getSnapshot().some((root) => isPathInsideRoot(root, cwd))
								? { claim: 'projectless' }
								: null
						},
						inject: () => ({
							api: postApi,
							ctx,
							isRootKnown: (cwd) => rootsStore.getSnapshot().some((root) => isPathInsideRoot(root, cwd)),
						}),
					}, ProjectlessComposer))
				} catch (error) {
					reportClientFailure('apply', error)
				}
			},
		}
	},
})

