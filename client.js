/**
 * dsh-purge — Client half.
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
 *    with classes renamed under the `dshpurge-` prefix and colours kept on
 *    theme tokens. React is the one shared module, taken from the page's
 *    frozen module table.
 *
 * @module dsh-purge/client
 */

window.__ModuleLoader__.load({
	id: '@local/dsh-purge',
	factory(require) {
		const React = require('react')
		const h = React.createElement
		const { Fragment, useRef, useState, useSyncExternalStore, useLayoutEffect } = React

		/** Must equal the package name: the loader keys the factory by it. */
		const PLUGIN_ID = '@local/dsh-purge'

		/** Locale namespace for this package's own copy. */
		const NS = 'dshPurge'
		/** Host route (document-relative, so a mount prefix keeps working). */
		const DELETE_ROUTE = 'api/dsh-purge.delete'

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
			return h('div', { className: 'dshpurge-item-wrap' },
				separatorBefore === true && h('div', { className: 'dshpurge-separator', role: 'separator' }),
				h('button', {
					type: 'button',
					role: 'menuitem',
					className: danger === true ? 'dshpurge-item dshpurge-item-danger' : 'dshpurge-item',
					disabled: disabled === true,
					title,
					onClick: onSelect,
				},
					icon !== undefined && h('span', { className: 'dshpurge-item-icon' }, icon),
					h('span', { className: 'dshpurge-item-label' }, children)))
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
			return h('div', { className: 'dshpurge-modal-root', role: 'presentation' },
				h('div', { className: 'dshpurge-modal-mask', 'aria-hidden': 'true', onClick: onClose }),
				h('div', {
					ref: dialogRef,
					tabIndex: -1,
					className: 'dshpurge-modal-dialog',
					role: 'dialog',
					'aria-modal': 'true',
					'aria-label': title,
				},
					h('div', { className: 'dshpurge-modal-content' },
						h('div', { className: 'dshpurge-modal-header' },
							h('h2', { className: 'dshpurge-modal-title' }, title),
							h('button', {
								type: 'button',
								className: 'dshpurge-modal-close',
								'aria-label': closeLabel,
								onClick: onClose,
							}, CloseIcon())),
						description !== undefined && description !== '' &&
							h('p', { className: 'dshpurge-modal-description' }, description),
						children !== undefined && h('div', { className: 'dshpurge-modal-body' }, children)),
					footer !== undefined && h('div', { className: 'dshpurge-modal-footer' }, footer)))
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
				className: danger === true ? 'dshpurge-button dshpurge-button-danger' : 'dshpurge-button',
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
			}, h('div', { className: 'dshpurge-status', role: 'status' }, t('notice.detail', { key: String(notice) })))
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
							console.warn('dsh-purge: post-delete refresh failed', reason)
						}
						setDeleting(false)
						requestStore.set(null)
						// The Host said the session was still held in memory, so
						// its row comes back on the next pull no matter what the
						// Client does. Say so instead of leaving a dead row.
						if (!removed && result?.wasLive === true) noticeStore.set(request.sessionId)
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
				deleting && h('div', { className: 'dshpurge-status', role: 'status' }, t('confirm.pending')),
				error !== null && h('div', { className: 'dshpurge-error', role: 'alert' }, error))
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
.dshpurge-item-wrap { position: relative; }
.dshpurge-item {
  display: flex; align-items: center; gap: 6px; width: 100%;
  min-height: 34px; padding: 6px 8px; border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent; cursor: pointer; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-primary); text-align: left;
}
.dshpurge-item:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshpurge-item:focus-visible:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover); outline: none;
}
.dshpurge-item:disabled { opacity: 0.4; cursor: not-allowed; }
.dshpurge-item-danger { color: var(--dsw-alias-state-error-primary); }
.dshpurge-item-danger .dshpurge-item-icon { color: var(--dsw-alias-state-error-primary); }
.dshpurge-item-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); }
.dshpurge-item-danger:focus-visible:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-danger); outline: none;
}
.dshpurge-item-icon {
  display: inline-flex; flex: none; width: 14px; height: 14px;
  align-items: center; justify-content: center; color: var(--dsw-alias-menu-icon);
}
.dshpurge-item-icon svg { width: 14px; height: 14px; }
.dshpurge-item-label {
  flex: 1; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap;
}
.dshpurge-separator {
  height: 0.5px; margin: 3px 2px; background: var(--dsw-alias-border-l2);
}
.dshpurge-modal-root {
  pointer-events: auto; position: fixed; inset: 0; z-index: 1000;
  display: flex; align-items: center; justify-content: center;
  padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px;
}
.dshpurge-modal-mask {
  position: absolute; inset: var(--dsh-frame-chrome-top, 0px) 0 0;
  backdrop-filter: var(--dsw-mask-blur, blur(2px));
}
.dshpurge-modal-mask::after {
  content: ''; position: absolute; inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  animation: dshpurge-enter var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease);
}
.dshpurge-modal-dialog {
  box-sizing: border-box; position: relative; z-index: 1;
  display: flex; flex-direction: column; gap: 20px;
  width: min(380px, 100%); padding: 0 0 24px; overflow: hidden; border: 0;
  border-radius: var(--dsw-radius-panel, 28px);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, 0 3px 8px rgba(0,0,0,0.04));
  animation: dshpurge-enter var(--ds-transition-duration, 0.2s) var(--ds-ease-in-out, ease);
}
.dshpurge-modal-dialog:focus { outline: none; }
@keyframes dshpurge-enter { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .dshpurge-modal-mask::after, .dshpurge-modal-dialog { animation: none; }
}
.dshpurge-modal-content { display: flex; flex-direction: column; width: 100%; }
.dshpurge-modal-header {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; padding: 22px 14px 12px 24px;
}
.dshpurge-modal-title {
  margin: 0; font-size: 16px; line-height: 24px; font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dshpurge-modal-close {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent; cursor: pointer; color: var(--dsw-alias-label-secondary);
}
.dshpurge-modal-close:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshpurge-modal-description {
  margin: 0; padding: 0 24px; font-size: 14px; line-height: 22px;
  font-weight: 400; color: var(--dsw-alias-label-primary);
}
.dshpurge-modal-body {
  display: flex; flex-direction: column; min-width: 0;
  margin-top: 20px; padding: 0 24px;
}
.dshpurge-modal-footer {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 8px; padding: 0 24px;
}
.dshpurge-button {
  box-sizing: border-box; display: inline-flex; align-items: center;
  justify-content: center; gap: 4px; height: 36px; padding: 0 14px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 12px);
  cursor: pointer; font-size: 14px; line-height: 22px;
  color: var(--dsw-alias-label-primary); background: transparent;
}
.dshpurge-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshpurge-button:disabled { cursor: not-allowed; opacity: 0.4; }
.dshpurge-button-danger:not(:disabled) { color: var(--dsw-alias-state-error-primary); }
.dshpurge-status {
  color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
}
.dshpurge-error {
  color: var(--dshpurge-error, var(--dsw-alias-state-error-primary));
  margin-top: 8px; font-size: 12px; line-height: 18px;
}
`

		/** Dictionary for both shipped locales. */
		const DICTIONARIES = {
			zh: {
				'menu.deleteSession': '删除会话',
				'menu.deleteArchived': '删除归档',
				'confirm.title': '永久删除这个会话？',
				'confirm.desc': '“{title}”的对话记录、工作区记录与缓存将被彻底清除，无法恢复。',
				'confirm.action': '确认删除',
				'confirm.pending': '正在删除…',
				'notice.title': '记录已删除，但这一行还在',
				'notice.desc': '对话记录和工作区数据已被彻底清除，无法恢复。',
				'notice.detail': '这个会话当前还在 DSH 进程里运行着，所以它的条目会被重新列出来，直到重启 DSH 才会消失。重启后就不会再出现了。',
				'notice.action': '知道了',
				'cancel': '取消',
				'close': '关闭',
			},
			en: {
				'menu.deleteSession': 'Delete session',
				'menu.deleteArchived': 'Delete archive',
				'confirm.title': 'Permanently delete this session?',
				'confirm.desc': 'The conversation log, workspace records and cache for “{title}” will be destroyed. This cannot be undone.',
				'confirm.action': 'Delete',
				'confirm.pending': 'Deleting…',
				'notice.title': 'Records deleted, but the row is still there',
				'notice.desc': 'The conversation log and workspace data were destroyed. This cannot be undone.',
				'notice.detail': 'This session is still held by the running DSH process, so its row keeps being listed and will only disappear after you restart DSH.',
				'notice.action': 'Got it',
				'cancel': 'Cancel',
				'close': 'Close',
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
						console.warn('dsh-purge: could not leave the deleted session', reason)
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

				// Re-assert the archive membership locally. The Host archived this
				// session before destroying it, and that membership is what hides
				// the row (`sessionVisible` in dsh-client-ui-workspace
				// client.js:361: `case "default": return !archived.has(session.id)`).
				// The Workspace `follow` stream would deliver the same set a moment
				// later, but installing it here makes the row leave on this tick
				// rather than whenever the frame lands.
				//
				// Safe after the delete: `workspaceRegistry.archiveSession` returns
				// early when the id is already archived (`dsh-workspace/lib/index.js:526`)
				// BEFORE its `sessionKnown` check on the next line, so the call is
				// idempotent and cannot fail merely because the log is now gone.
				// It also calls `clearMain()` when this was the session on screen,
				// which covers the case where no replacement could be found.
				if (result?.archived !== false) {
					try {
						await uiWorkspace?.archiveSession?.(sessionId)
					} catch {
						// Not archived and no longer findable, or no such service:
						// the visibility check below still reports the truth.
					}
				}

				// Re-pull so the catalog reflects the deletion, then judge success by
				// VISIBILITY rather than by catalog membership. A live Host session
				// is re-listed on every pull (`SessionCorpus.listSessions()` unions
				// live memory over disk), so its row can remain in the catalog while
				// being invisible — which is the outcome that actually matters.
				for (let attempt = 0; attempt < 4; attempt++) {
					await sessions?.refresh?.()
					if (rowIsHidden(ctx, sessionId)) return true
				}
				return rowIsHidden(ctx, sessionId)
			} catch (reason) {
				// Settling is cosmetic: the deletion already happened, so a
				// failure here must not be reported as a failed deletion.
				console.warn('dsh-purge: post-delete refresh failed', reason)
				return false
			}
		}

		/**
		 * Whether a session's row is no longer shown in the sidebar.
		 *
		 * Two independent reasons make a row invisible, and either is success:
		 *
		 * 1. The id is gone from the catalog entirely (a cold session: the Host
		 *    stopped listing it once its files went).
		 * 2. The id is in the registry's archive set, which the sidebar's own
		 *    visibility filter drops in the default view — this is the case a
		 *    still-live Host session lands in.
		 *
		 * Checking only (1) would report failure for every live session even
		 * though the user cannot see it, which is what made the previous version
		 * raise a "restart to clear it" notice it did not need.
		 *
		 * @param ctx - the Client plugin context.
		 * @param sessionId - the session that was deleted.
		 * @returns whether the row is hidden.
		 */
		function rowIsHidden(ctx, sessionId) {
			const archived = ctx.get('workspaces')?.list?.getSnapshot?.()?.archivedSessionIds
			if (Array.isArray(archived) && archived.includes(sessionId)) return true
			return ctx.get('sessions')?.list?.getSnapshot?.()?.byId?.[sessionId] === undefined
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
				const requestStore = createStore(null)
				const noticeStore = createStore(null)

				ctx.effect(() => {
					const existing = document.querySelector('style[data-dsh-purge]')
					if (existing !== null) return () => {}
					const tag = document.createElement('style')
					tag.setAttribute('data-dsh-purge', '')
					tag.textContent = CSS
					document.head.appendChild(tag)
					return () => { tag.remove() }
				}, 'dsh-purge: styles')

				ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'dsh-purge: dictionaries')

				// The row: closes the menu, then opens the confirmation dialog.
				ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
					name: 'sidebar.workspaces.session.menu.item',
					id: 'dsh-purge.delete',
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
				ctx.slots.inject('shell.overlay', () => ctx.slots.register({
					name: 'shell.overlay',
					id: 'dsh-purge.confirm',
					locale: NS,
					inject: () => ({
						requestStore,
						noticeStore,
						settle: (sessionId, result) => settleAfterDelete(ctx, sessionId, result),
					}),
				}, DeleteConfirmDialog))
			},
		}
	},
})
