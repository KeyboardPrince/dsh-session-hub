/**
 * dsh-purge — Client half.
 *
 * Adds two rows to the bottom of a session row's "..." menu
 * (`sidebar.workspaces.session.menu.item`, after the shipped archive row at
 * 400): "move to trash" for that one session, and "manage in bulk", which
 * opens a dialog for ticking several sessions at once and for the trash
 * itself. Every row that acts on the catalog opens a dialog from a shared
 * store; nothing deletes anything for good except the trash actions.
 *
 * Two structural facts drive the shape of this file:
 *
 * 1. A dialog cannot live inside the menu row. The row unmounts with the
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
		const { Fragment, useEffect, useRef, useState, useSyncExternalStore, useLayoutEffect } = React

		/** Must equal the package name: the loader keys the factory by it. */
		const PLUGIN_ID = '@local/dsh-purge'

		/** Locale namespace for this package's own copy. */
		const NS = 'dshPurge'
		/** Host route (document-relative, so a mount prefix keeps working). */
		const DELETE_ROUTE = 'api/dsh-purge.delete'
		/** Host route for everything the management dialog needs. */
		const API_ROUTE = 'api/dsh-purge.api'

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

		/** Checkbox-list glyph for the bulk-management row. */
		function ListIcon() {
			const rows = [
				'M2.5 4.5H4.5', 'M2.5 8H4.5', 'M2.5 11.5H4.5',
				'M6.5 4.5H13.5', 'M6.5 8H13.5', 'M6.5 11.5H13.5',
			]
			return icon16(rows.map((d, i) => h('path', { key: i, d, stroke: 'currentColor' })))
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
		 * @param props.wide - use the wider dialog for a list.
		 * @returns the dialog, or null.
		 */
		function PurgeModal({ open, onClose, title, closeLabel, description, children, footer, wide }) {
			const dialogRef = useRef(null)
			// Called before the early return so hook order stays stable.
			useModalLayer(dialogRef, open, onClose)
			if (open !== true) return null
			const className = wide === true ? 'dshpurge-modal-dialog dshpurge-modal-dialog-wide' : 'dshpurge-modal-dialog'
			return h('div', { className: 'dshpurge-modal-root', role: 'presentation' },
				h('div', { className: 'dshpurge-modal-mask', 'aria-hidden': 'true', onClick: onClose }),
				h('div', {
					ref: dialogRef,
					tabIndex: -1,
					className,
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
		 * @param props.small - the compact size used inside rows.
		 * @param props.onClick - click handler.
		 * @param props.children - label.
		 * @returns the button.
		 */
		function PurgeButton({ danger, disabled, autoFocus, small, onClick, children }) {
			const classes = ['dshpurge-button']
			if (danger === true) classes.push('dshpurge-button-danger')
			if (small === true) classes.push('dshpurge-button-sm')
			return h('button', {
				type: 'button',
				className: classes.join(' '),
				disabled: disabled === true,
				'data-modal-autofocus': autoFocus === true ? '' : undefined,
				onClick,
			}, children)
		}

		// ---------------------------------------------------------------------
		// The menu row
		// ---------------------------------------------------------------------

		/**
		 * The `sidebar.workspaces.session.menu.item` row that trashes one session.
		 *
		 * The label follows the row's archive state so an archived row reads
		 * differently, but both entries name the same move to the trash; nothing
		 * here deletes anything for good.
		 *
		 * @param props.sessionId - the session this occurrence belongs to.
		 * @param props.displayTitle - its display title.
		 * @param props.useMenuOpenState - the menu's own open state.
		 * @param props.useWorkspaces - workspace snapshot selector (archive set).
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

		/**
		 * The second `sidebar.workspaces.session.menu.item` row: bulk management.
		 *
		 * The menu's keyboard walk reads `button[role="menuitem"]` out of the
		 * DOM, so this cannot be a second button inside the row above — it is a
		 * separate registration with its own order.
		 *
		 * @param props.useMenuOpenState - the menu's own open state.
		 * @param props.openManager - opens the batch dialog.
		 * @param props.t - locale lookup for this namespace.
		 * @returns the row.
		 */
		function PurgeManageMenuItem(props) {
			const { useMenuOpenState, openManager, t } = props
			const [, setMenuOpen] = useMenuOpenState()
			return h(MenuItemButton, {
				icon: ListIcon(),
				title: t('manage.title'),
				onSelect: () => {
					setMenuOpen(false)
					openManager()
				},
			}, t('manage.menu'))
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
		 * The notice shown when a session was moved to the trash but the Host
		 * could not detach it from the live store, so its row stays until the
		 * next restart.
		 *
		 * Saying nothing here was the original defect: the row stays, the dialog
		 * closes, and the user is left with a session whose files are gone and no
		 * explanation.
		 *
		 * This is the fallback path, not the normal one. The Host detaches a live
		 * session through `SessionStore.liveEntryFor` + `detachEntered` — two
		 * methods that exist on the real store but are absent from the cordis
		 * service catalog — and the row then leaves on its own. The notice only
		 * fires when the Host reports `evicted !== true` for a session that was
		 * live, which means this DSH build's store does not expose that pair. In
		 * that case a restart is genuinely the only thing that clears the row.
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
				deleting && h('div', { className: 'dshpurge-status', role: 'status' }, t('confirm.pending')),
				error !== null && h('div', { className: 'dshpurge-error', role: 'alert' }, error))
		}

		// ---------------------------------------------------------------------
		// The batch manager dialog
		// ---------------------------------------------------------------------

		/**
		 * View state for the batch manager dialog.
		 *
		 * Store-driven rather than `useState`-driven for the same reason the
		 * confirmation dialog is: the offline test drives this component
		 * through a stubbed React whose `useState` cannot carry a value from
		 * one render to the next, while `useSyncExternalStore` reads the real
		 * current value. Everything the user can change — the open tab, the
		 * selection, the last batch result — therefore lives in one object.
		 *
		 * `open` is part of the snapshot rather than a prop because the menu
		 * row that opens this dialog unmounts with its menu: the request has
		 * to outlive the row that made it.
		 *
		 * @returns the store.
		 */
		function createBatchStore() {
			return createStore({
				open: false,
				tab: 'sessions',
				phase: 'idle',
				data: null,
				error: null,
				selected: [],
				busy: false,
				result: null,
			})
		}

		/**
		 * Human-readable byte count.
		 *
		 * The Host reports the size of the session log file it stat'ed; a
		 * session created in this process has not been written yet, so there is
		 * nothing to report and a dash is the honest answer.
		 *
		 * @param value - bytes, or anything else the Host reported.
		 * @returns the formatted size.
		 */
		function formatBytes(value) {
			if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
			if (value < 1024) return `${value} B`
			const units = ['KB', 'MB', 'GB', 'TB']
			let size = value / 1024
			let unit = 0
			while (size >= 1024 && unit < units.length - 1) {
				size /= 1024
				unit += 1
			}
			return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`
		}

		/**
		 * Local date and time for an epoch-ms value.
		 *
		 * @param value - the timestamp, or anything else the Host reported.
		 * @returns the formatted time.
		 */
		function formatTime(value) {
			if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
			const date = new Date(value)
			return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
		}

		/**
		 * Ask the user to confirm something irreversible.
		 *
		 * A missing `window.confirm` is treated as consent rather than refusal,
		 * because that is the honest reading of a non-browser host: there is
		 * nobody to ask, and silently returning false would make the action
		 * unreachable rather than safe.
		 *
		 * @param message - what to ask.
		 * @returns whether to go ahead.
		 */
		function confirmOnPage(message) {
			if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
			return window.confirm(message) === true
		}

		/**
		 * The badges one session row can carry.
		 *
		 * @param props.row - the Host's row.
		 * @param props.t - locale lookup.
		 * @returns the badges, or null when there is nothing to say.
		 */
		function SessionBadges({ row, t }) {
			const badges = []
			if (row.orphan === true) {
				badges.push(h('span', { key: 'orphan', className: 'dshpurge-badge dshpurge-badge-orphan' }, t('row.orphan')))
			}
			if (row.origin === 'subagent') {
				badges.push(h('span', { key: 'subagent', className: 'dshpurge-badge' }, t('row.subagent')))
			}
			if (row.live === true) {
				badges.push(h('span', { key: 'live', className: 'dshpurge-badge dshpurge-badge-live' }, t('row.live')))
			}
			return badges.length === 0 ? null : h(Fragment, null, badges)
		}

		/**
		 * What a session row says under its title.
		 *
		 * Size is only there when the Host could measure a log file; a session
		 * created in this process has nothing written yet, and a dash would be
		 * noise, so the field is simply left out.
		 *
		 * @param row - the Host's row.
		 * @returns the subtitle text.
		 */
		function sessionSubtitle(row) {
			const parts = []
			if (typeof row.cwd === 'string' && row.cwd !== '') parts.push(row.cwd)
			if (typeof row.sizeBytes === 'number' && Number.isFinite(row.sizeBytes)) parts.push(formatBytes(row.sizeBytes))
			if (typeof row.createdAt === 'number' && Number.isFinite(row.createdAt)) parts.push(formatTime(row.createdAt))
			return parts.join(' · ')
		}

		/**
		 * One tickable session in the bulk list.
		 *
		 * @param props.row - the Host's row.
		 * @param props.title - its display title, or its id.
		 * @param props.checked - whether it is selected.
		 * @param props.onToggle - flips the selection.
		 * @param props.t - locale lookup.
		 * @returns the row.
		 */
		function BatchSessionRow({ row, title, checked, onToggle, t }) {
			const subtitle = sessionSubtitle(row)
			return h('li', { className: 'dshpurge-list-row' },
				h('input', {
					type: 'checkbox',
					className: 'dshpurge-check',
					checked: checked === true,
					'aria-label': title,
					onChange: () => onToggle(row.sessionId),
				}),
				h('div', { className: 'dshpurge-row-body' },
					h('div', { className: 'dshpurge-row-main' }, title, SessionBadges({ row, t })),
					subtitle !== '' && h('div', { className: 'dshpurge-row-sub' }, subtitle)))
		}

		/**
		 * One entry in the trash, with the two things that can happen to it.
		 *
		 * @param props.entry - the Host's trash entry.
		 * @param props.busy - a Host call is in flight.
		 * @param props.onRestore - puts it back where it came from.
		 * @param props.onPurge - deletes it for good.
		 * @param props.t - locale lookup.
		 * @returns the row.
		 */
		function BatchTrashRow({ entry, busy, onRestore, onPurge, t }) {
			const title = typeof entry.title === 'string' && entry.title !== '' ? entry.title : String(entry.sessionId ?? entry.entryId)
			const parts = []
			if (typeof entry.trashedAt === 'number' && Number.isFinite(entry.trashedAt)) {
				parts.push(`${t('trash.trashedAt')} ${formatTime(entry.trashedAt)}`)
			}
			if (typeof entry.sizeBytes === 'number' && Number.isFinite(entry.sizeBytes)) {
				parts.push(`${t('trash.size')} ${formatBytes(entry.sizeBytes)}`)
			}
			return h('li', { className: 'dshpurge-list-row' },
				h('div', { className: 'dshpurge-row-body' },
					h('div', { className: 'dshpurge-row-main' }, title),
					h('div', { className: 'dshpurge-row-sub' }, parts.length === 0 ? t('trash.missingMeta') : parts.join(' · '))),
				h('div', { className: 'dshpurge-row-actions' },
					h(PurgeButton, { small: true, disabled: busy, onClick: () => onRestore(entry.entryId) }, t('trash.restore')),
					h(PurgeButton, {
						small: true, danger: true, disabled: busy, onClick: () => onPurge(entry.entryId),
					}, t('trash.purge'))))
		}

		/**
		 * The `shell.overlay` entry for bulk management.
		 *
		 * One dialog with two tabs: the live catalog (tick rows, move them to
		 * the trash together) and the trash itself (restore or delete for good).
		 * The trash half is why the plugin still has an entry point for undo
		 * after the settings page was dropped.
		 *
		 * Everything the user can change lives in the shared store, because the
		 * offline test's stubbed React cannot carry `useState` across renders
		 * and because the menu row that opens this unmounts with its menu.
		 *
		 * @param props.store - the shared batch store.
		 * @param props.openManager - opens the dialog and loads it.
		 * @param props.closeManager - dismisses it.
		 * @param props.setTab - switches between sessions and trash.
		 * @param props.toggleSelect - flips one session's tick.
		 * @param props.setSelection - replaces the whole selection.
		 * @param props.trashSelected - trashes the ticked sessions.
		 * @param props.restoreEntry - restores one trash entry.
		 * @param props.purgeEntry - deletes one trash entry for good.
		 * @param props.emptyTrash - deletes every trash entry for good.
		 * @param props.useSessions - catalog selector hook, for display titles.
		 * @param props.t - locale lookup.
		 * @returns the dialog, or null when it is closed.
		 */
		function BatchManagerDialog(props) {
			const {
				store, closeManager, setTab, toggleSelect, setSelection,
				trashSelected, restoreEntry, purgeEntry, emptyTrash, useSessions, t,
			} = props
			const view = useSyncExternalStore(store.subscribe, store.getSnapshot)
			const catalog = useSessions((state) => state?.byId) ?? {}
			if (view.open !== true) return null

			const data = view.data ?? {}
			const sessions = Array.isArray(data.sessions) ? data.sessions : []
			const trash = Array.isArray(data.trash) ? data.trash : []
			const selected = Array.isArray(view.selected) ? view.selected : []
			const pretty = (sessionId) => {
				const entry = catalog[sessionId]
				return typeof entry?.displayTitle === 'string' && entry.displayTitle !== '' ? entry.displayTitle : sessionId
			}
			const tab = (id) => h('button', {
				key: id,
				type: 'button',
				className: 'dshpurge-tab',
				role: 'tab',
				'aria-selected': view.tab === id ? 'true' : 'false',
				disabled: view.busy,
				onClick: () => setTab(id),
			}, t(id === 'trash' ? 'manage.tabTrash' : 'manage.tabSessions'))

			let body = null
			if (view.tab === 'trash') {
				body = h(Fragment, null,
					h('p', { className: 'dshpurge-muted' }, t('trash.count', { count: trash.length })),
					trash.length === 0
						? h('p', { className: 'dshpurge-empty' }, t('trash.empty'))
						: h('ul', { className: 'dshpurge-list' }, trash.map((entry) => h(BatchTrashRow, {
							key: entry.entryId, entry, busy: view.busy, onRestore: restoreEntry, onPurge: purgeEntry, t,
						}))))
			} else {
				// A running session cannot be trashed — the Host refuses it — so
				// select-all leaves those rows out instead of queueing failures.
				const selectable = sessions.filter((row) => row.live !== true).map((row) => row.sessionId)
				body = h(Fragment, null,
					h('div', { className: 'dshpurge-toolbar' },
						h(PurgeButton, {
							small: true,
							disabled: view.busy || selectable.length === 0,
							onClick: () => setSelection(selectable),
						}, t('manage.selectAll')),
						h(PurgeButton, {
							small: true,
							disabled: view.busy || selected.length === 0,
							onClick: () => setSelection([]),
						}, t('manage.selectNone')),
						h('span', { className: 'dshpurge-muted' },
							t('manage.count', { count: sessions.length, selected: selected.length }))),
					sessions.length === 0
						? h('p', { className: 'dshpurge-empty' }, t('manage.empty'))
						: h('ul', { className: 'dshpurge-list' }, sessions.map((row) => h(BatchSessionRow, {
							key: row.sessionId,
							row,
							title: pretty(row.sessionId),
							checked: selected.includes(row.sessionId),
							onToggle: toggleSelect,
							t,
						}))))
			}

			const action = view.tab === 'trash'
				? h(PurgeButton, {
					danger: true,
					disabled: view.busy || trash.length === 0,
					onClick: emptyTrash,
				}, t('trash.purgeAll'))
				: h(PurgeButton, {
					danger: true,
					disabled: view.busy || selected.length === 0,
					onClick: () => trashSelected(selected),
				}, view.busy ? t('action.trashing') : t('action.trashSelected'))

			return h(PurgeModal, {
				open: true,
				wide: true,
				onClose: closeManager,
				closeLabel: t('close'),
				title: t('manage.title'),
				description: t('manage.description'),
				footer: h(Fragment, null,
					h(PurgeButton, { disabled: view.busy, onClick: closeManager }, t('close')),
					action),
			},
				h('div', { className: 'dshpurge-tabs', role: 'tablist' }, tab('sessions'), tab('trash')),
				view.phase === 'loading' && h('div', { className: 'dshpurge-status', role: 'status' }, t('manage.loading')),
				view.error !== null && h('div', { className: 'dshpurge-error', role: 'alert' },
					t('error.request', { message: view.error })),
				body,
				view.result !== null && h('div', { className: 'dshpurge-status', role: 'status' },
					t('action.result', { ok: view.result.ok, failed: view.result.failed }),
					view.result.detail !== '' && h('div', null, t('action.resultDetail', { detail: view.result.detail }))))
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
.dshpurge-modal-dialog-wide { width: min(520px, 100%); }
.dshpurge-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dshpurge-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
.dshpurge-muted { color: var(--dsw-alias-label-secondary); }
.dshpurge-badge {
  display: inline-block; margin-right: 4px; padding: 1px 6px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px;
}
.dshpurge-badge-orphan { color: var(--dsw-alias-state-warning-primary, inherit); }
.dshpurge-badge-live { color: var(--dsw-alias-state-success-primary, inherit); }
.dshpurge-row-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.dshpurge-button-sm { height: 28px; padding: 0 10px; font-size: 12px; }
.dshpurge-empty { margin: 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dshpurge-tabs {
  display: flex; gap: 4px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.dshpurge-tab {
  box-sizing: border-box; height: 30px; padding: 0 10px; border: none;
  border-bottom: 2px solid transparent; background: transparent; cursor: pointer;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px;
}
.dshpurge-tab:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dshpurge-tab[aria-selected="true"] {
  color: var(--dsw-alias-label-primary);
  border-bottom-color: var(--dsw-alias-label-primary);
}
.dshpurge-tab:disabled { cursor: not-allowed; opacity: 0.4; }
.dshpurge-list {
  display: flex; flex-direction: column; gap: 2px;
  max-height: 46vh; overflow-y: auto; margin: 0; padding: 0; list-style: none;
}
.dshpurge-list-row {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 8px; border-radius: var(--dsw-radius-sm, 8px);
}
.dshpurge-list-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshpurge-row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dshpurge-row-main { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshpurge-row-sub { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
`

		/** Dictionary for both shipped locales. */
		const DICTIONARIES = {
			zh: {
				'menu.deleteSession': '移到回收站',
				'menu.deleteArchived': '移到回收站',
				'confirm.title': '把这个会话移到回收站？',
				'confirm.desc': '“{title}”的对话记录与缓存会被移到回收站，在回收站里彻底删除之前都可以恢复。',
				'confirm.action': '移到回收站',
				'confirm.pending': '正在移动…',
				'notice.title': '已经移到回收站，但这一行还在',
				'notice.desc': '对话记录与工作区数据已经移出，可以随时从回收站恢复。',
				'notice.detail': '插件已经把对话记录移进回收站，但没能把这个会话从 DSH 进程的内存里摘掉，所以这一行还会继续列着，直到重启 DSH 才会消失。',
				'notice.action': '知道了',
				'cancel': '取消',
				'close': '关闭',
				'manage.menu': '批量管理…',
				'manage.title': '批量管理',
				'manage.description': '勾选多个会话一起移到回收站，或者处理回收站里的会话。',
				'manage.tabSessions': '会话',
				'manage.tabTrash': '回收站',
				'manage.selectAll': '全选',
				'manage.selectNone': '取消全选',
				'manage.count': '共 {count} 个，已选 {selected} 个',
				'manage.empty': '没有可管理的会话。',
				'manage.loading': '正在读取…',
				'manage.noneSelected': '请先勾选至少一个会话。',
				'row.orphan': '孤儿',
				'row.live': '运行中',
				'row.subagent': '子代理',
				'action.trashSelected': '把选中的移到回收站',
				'action.trashing': '正在移动…',
				'action.result': '成功 {ok} 个，失败 {failed} 个。',
				'action.resultDetail': '失败：{detail}',
				'trash.title': '回收站',
				'trash.empty': '回收站是空的。',
				'trash.count': '回收站里有 {count} 个会话。',
				'trash.restore': '恢复',
				'trash.purge': '彻底删除',
				'trash.purgeAll': '清空回收站',
				'trash.purgeConfirm': '彻底删除后无法恢复，确定继续吗？',
				'trash.trashedAt': '移入时间',
				'trash.size': '占用',
				'trash.missingMeta': '（缺少记录文件）',
				'error.request': '请求失败：{message}',
			},
			en: {
				'menu.deleteSession': 'Move to trash',
				'menu.deleteArchived': 'Move to trash',
				'confirm.title': 'Move this session to the trash?',
				'confirm.desc': 'The conversation log and cache for “{title}” will be moved to the trash, where it can be restored until you delete it permanently.',
				'confirm.action': 'Move to trash',
				'confirm.pending': 'Moving…',
				'notice.title': 'Moved to the trash, but the row is still there',
				'notice.desc': 'The conversation log and workspace data have been moved out and can be restored from the trash.',
				'notice.detail': 'The plugin moved the conversation log into the trash but could not detach this session from the running DSH process, so the row keeps being listed until you restart DSH.',
				'notice.action': 'Got it',
				'cancel': 'Cancel',
				'close': 'Close',
				'manage.menu': 'Manage in bulk…',
				'manage.title': 'Manage in bulk',
				'manage.description': 'Tick several sessions to move them to the trash together, or deal with what is already in the trash.',
				'manage.tabSessions': 'Sessions',
				'manage.tabTrash': 'Trash',
				'manage.selectAll': 'Select all',
				'manage.selectNone': 'Clear selection',
				'manage.count': '{count} total, {selected} selected',
				'manage.empty': 'There is nothing to manage.',
				'manage.loading': 'Loading…',
				'manage.noneSelected': 'Tick at least one session first.',
				'row.orphan': 'Orphan',
				'row.live': 'Running',
				'row.subagent': 'Subagent',
				'action.trashSelected': 'Move selected to trash',
				'action.trashing': 'Moving…',
				'action.result': '{ok} succeeded, {failed} failed.',
				'action.resultDetail': 'Failed: {detail}',
				'trash.title': 'Trash',
				'trash.empty': 'The trash is empty.',
				'trash.count': '{count} session(s) in the trash.',
				'trash.restore': 'Restore',
				'trash.purge': 'Delete permanently',
				'trash.purgeAll': 'Empty the trash',
				'trash.purgeConfirm': 'Deleting permanently cannot be undone. Continue?',
				'trash.trashedAt': 'Trashed at',
				'trash.size': 'Size',
				'trash.missingMeta': ' (manifest missing)',
				'error.request': 'Request failed: {message}',
			},
		}

		/**
		 * POST one action to the Host API and unwrap its payload.
		 *
		 * Both routes sit behind Connection's `/api` route, so the Host/Origin
		 * fence and the browser-session cookie are applied before the handler
		 * runs and no token is handled here. The URLs are document-relative so
		 * a mount prefix keeps working.
		 *
		 * @param route - the route to post to.
		 * @param body - the JSON body.
		 * @param failureLabel - how to describe an HTTP failure to the user.
		 * @returns the Host's payload.
		 * @throws with the Host's own message when it refuses.
		 */
		async function postJson(route, body, failureLabel) {
			let response
			try {
				response = await fetch(route, {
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
				: `${failureLabel}（HTTP ${response.status}）`
			throw new Error(message)
		}

		/**
		 * Ask the Host half to move one session to the trash.
		 *
		 * @param sessionId - the session to trash.
		 * @returns resolution once the Host confirms the move.
		 * @throws with the Host's own message when it refuses.
		 */
		async function requestPurge(sessionId) {
			return postJson(DELETE_ROUTE, { sessionId }, '操作失败')
		}

		/**
		 * Call one management action.
		 *
		 * @param action - the action name the Host's `runAction` accepts.
		 * @param body - the action's parameters.
		 * @returns the action's result.
		 * @throws with the Host's own message when it refuses.
		 */
		async function requestAction(action, body) {
			return postJson(API_ROUTE, { action, ...(body ?? {}) }, '请求失败')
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
				console.warn('dsh-purge: post-delete refresh failed', reason)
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
				const managerStore = createBatchStore()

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

				const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (key) => key

				/**
				 * Read one field out of the batch store without losing the rest.
				 *
				 * @param patch - the fields to change.
				 */
				const patchManager = (patch) => {
					managerStore.set({ ...managerStore.getSnapshot(), ...patch })
				}

				/**
				 * Pull everything the dialog shows from the Host.
				 *
				 * A failure is kept as text in the dialog rather than thrown: the
				 * dialog keeps its shape, and the user gets the Host's own reason
				 * instead of an empty list.
				 */
				const loadManager = async () => {
					patchManager({ phase: 'loading', error: null })
					try {
						const payload = await requestAction('list')
						patchManager({
							phase: 'ready',
							data: {
								sessions: payload.sessions ?? [],
								trash: payload.trash ?? [],
							},
							// A row that left the list must not stay selected, or the
							// next batch would report a failure on a session that is
							// already in the trash.
							selected: managerStore.getSnapshot().selected.filter((id) => (payload.sessions ?? [])
								.some((row) => row.sessionId === id)),
						})
					} catch (reason) {
						patchManager({ phase: 'ready', error: reason instanceof Error ? reason.message : String(reason) })
					}
				}

				/**
				 * Run one Host call, keeping its failure on the page.
				 *
				 * @param work - the call to run.
				 * @returns whether it succeeded.
				 */
				const guarded = async (work) => {
					patchManager({ busy: true, error: null })
					try {
						await work()
						return true
					} catch (reason) {
						patchManager({ error: reason instanceof Error ? reason.message : String(reason) })
						return false
					} finally {
						patchManager({ busy: false })
					}
				}

				/**
				 * Open the dialog and start loading it.
				 *
				 * Opening first and loading second is deliberate: the dialog shows
				 * its own loading state, so the menu closes immediately instead of
				 * hanging on a Host round trip.
				 */
				const openManager = () => {
					patchManager({ open: true, tab: 'sessions', result: null })
					return loadManager()
				}

				const closeManager = () => {
					patchManager({ open: false })
				}

				const setTab = (tab) => {
					patchManager({ tab, result: null })
				}

				const toggleSelect = (sessionId) => {
					const selected = managerStore.getSnapshot().selected
					const next = selected.includes(sessionId)
						? selected.filter((id) => id !== sessionId)
						: [...selected, sessionId]
					patchManager({ selected: next, result: null })
				}

				const setSelection = (sessionIds) => {
					patchManager({ selected: Array.isArray(sessionIds) ? [...sessionIds] : [], result: null })
				}

				const trashSelected = (sessionIds) => guarded(async () => {
					const payload = await requestAction('deleteMany', { sessionIds })
					// The Host trashes what it can and reports the rest per row, so
					// the dialog must show both numbers instead of a bare failure.
					const failed = (payload.results ?? []).filter((row) => row.ok !== true)
					patchManager({
						selected: [],
						result: {
							ok: payload.succeeded ?? 0,
							failed: payload.failed ?? 0,
							detail: failed.map((row) => `${row.sessionId}: ${row.message ?? row.code ?? ''}`).join('; '),
						},
					})
					await loadManager()
					const sessions = ctx.get('sessions')
					for (const row of (payload.results ?? [])) {
						if (row.ok === true) await sessions?.handleSessionRemoved?.(row.sessionId)
					}
					await sessions?.refresh?.()
				})

				const restoreEntry = (entryId) => guarded(async () => {
					await requestAction('restore', { entryId })
					await loadManager()
					await ctx.get('sessions')?.refresh?.()
				})

				const purgeEntry = (entryId) => guarded(async () => {
					if (!confirmOnPage(t('trash.purgeConfirm'))) return
					await requestAction('purgeTrash', { entryId })
					await loadManager()
				})

				const emptyTrash = () => guarded(async () => {
					if (!confirmOnPage(t('trash.purgeConfirm'))) return
					await requestAction('emptyTrash', {})
					await loadManager()
				})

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

				// The second menu row: bulk management. It gets its own
				// registration, not a second button in the row above, because the
				// menu's keyboard walk reads `button[role="menuitem"]` per row.
				ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
					name: 'sidebar.workspaces.session.menu.item',
					id: 'dsh-purge.manage',
					// Between the archive row (400) and our own delete row (500).
					order: 450,
					locale: NS,
					inject: () => ({ openManager }),
				}, PurgeManageMenuItem))

				// The dialogs: separate entries, because a menu row unmounts with
				// its menu and `shell.overlay` receives no owner props.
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

				ctx.slots.inject('shell.overlay', () => ctx.slots.register({
					name: 'shell.overlay',
					id: 'dsh-purge.manage',
					locale: NS,
					inject: () => ({
						store: managerStore,
						openManager,
						closeManager,
						setTab,
						toggleSelect,
						setSelection,
						trashSelected,
						restoreEntry,
						purgeEntry,
						emptyTrash,
					}),
				}, BatchManagerDialog))
			},
		}
	},
})
