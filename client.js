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
		const { Fragment, useEffect, useRef, useState, useSyncExternalStore, useLayoutEffect } = React

		/** Must equal the package name: the loader keys the factory by it. */
		const PLUGIN_ID = '@local/dsh-purge'

		/** Locale namespace for this package's own copy. */
		const NS = 'dshPurge'
		/** Host route (document-relative, so a mount prefix keeps working). */
		const DELETE_ROUTE = 'api/dsh-purge.delete'
		/** Host route for everything the management page needs. */
		const API_ROUTE = 'api/dsh-purge.api'
		/** Our own settings page. A fresh id sits beside the shipped pages. */
		const SECTION_ID = 'dsh-purge-sessions'
		/** Priority values, ordered worst-last so a plain descending sort works. */
		const PRIORITY_LABELS = ['priority.none', 'priority.low', 'priority.normal', 'priority.high']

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
		// The settings page: bulk cleanup, sizes, annotations, trash
		// ---------------------------------------------------------------------

		/**
		 * View state for the session manager page.
		 *
		 * The page is store-driven rather than `useState`-driven for the same
		 * reason the confirmation dialog is: the offline test drives this
		 * component through a stubbed React whose `useState` cannot carry a
		 * value from one render to the next, while `useSyncExternalStore` reads
		 * the real current value. Everything the user can change — filters,
		 * selection, the last batch result — therefore lives in one object.
		 *
		 * @returns the store.
		 */
		function createManagerStore() {
			return createStore({
				phase: 'idle',
				data: null,
				error: null,
				search: '',
				tag: '',
				priority: '',
				includeSubagents: false,
				orphansOnly: false,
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
		 * Split the tag field on commas.
		 *
		 * @param text - the raw input value.
		 * @returns the trimmed, non-empty tags.
		 */
		function parseTags(text) {
			return String(text ?? '')
				.split(',')
				.map((tag) => tag.trim())
				.filter((tag) => tag !== '')
		}

		/**
		 * Apply the page's filters to the Host's rows.
		 *
		 * Kept free of React so the rules stay one readable function: a subagent
		 * row is hidden unless it is asked for, orphan-only keeps just the rows
		 * whose parent is gone, and the search box matches title, path and id so
		 * a row can be found by whatever the user remembers about it.
		 *
		 * @param rows - the Host's session rows.
		 * @param view - the current filters plus the annotation map.
		 * @param titleOf - resolves a session's display title.
		 * @returns the rows to render.
		 */
		function visibleSessions(rows, view, titleOf) {
			const query = String(view?.search ?? '').trim().toLowerCase()
			const annotations = view?.annotations ?? {}
			return (Array.isArray(rows) ? rows : []).filter((row) => {
				if (view?.includeSubagents !== true && row.origin === 'subagent') return false
				if (view?.orphansOnly === true && row.orphan !== true) return false
				const annotation = annotations[row.sessionId]
				if (view?.tag !== undefined && view.tag !== '' && !(annotation?.tags ?? []).includes(view.tag)) return false
				if (view?.priority !== undefined && view.priority !== ''
					&& String(annotation?.priority ?? 0) !== view.priority) return false
				if (query === '') return true
				const title = titleOf(row.sessionId) ?? ''
				return `${title}\n${row.cwd ?? ''}\n${row.sessionId}`.toLowerCase().includes(query)
			})
		}

		/**
		 * Ask before an irreversible step.
		 *
		 * A missing `confirm` (the offline test, a non-browser host) must not
		 * block the action, so the guard treats "no way to ask" as consent.
		 *
		 * @param message - what is about to happen.
		 * @returns whether to proceed.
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
			return badges.length === 0 ? null : h('div', null, badges)
		}

		/**
		 * One row's tags, note and priority, with its own Save.
		 *
		 * These three fields are plugin state: they go to the plugin's own file
		 * under DSH_HOME and never into a session log, which is what keeps them
		 * out of a model's context.
		 *
		 * @param props.sessionId - the session being annotated.
		 * @param props.annotation - what is stored now.
		 * @param props.onSave - called with the edited fields.
		 * @param props.t - locale lookup.
		 * @returns the editor.
		 */
		function AnnotationEditor({ sessionId, annotation, onSave, t }) {
			const [tags, setTags] = useState((annotation?.tags ?? []).join(', '))
			const [note, setNote] = useState(annotation?.note ?? '')
			const [priority, setPriority] = useState(String(annotation?.priority ?? 0))
			const [saved, setSaved] = useState(false)
			const save = () => {
				setSaved(false)
				const pending = onSave(sessionId, { tags: parseTags(tags), note, priority: Number(priority) })
				if (pending !== undefined && typeof pending.then === 'function') pending.then(() => setSaved(true))
			}
			return h(Fragment, null,
				h('div', { className: 'dshpurge-toolbar' },
					h('input', {
						className: 'dshpurge-input',
						type: 'text',
						value: tags,
						placeholder: t('tag.placeholder'),
						'aria-label': t('filter.tag'),
						onChange: (event) => setTags(event.target.value),
					}),
					h('select', {
						className: 'dshpurge-select',
						value: priority,
						'aria-label': t('filter.priority'),
						onChange: (event) => setPriority(event.target.value),
					}, PRIORITY_LABELS.map((key, index) => h('option', { key, value: String(index) }, t(key)))),
					h(PurgeButton, { onClick: save }, t('tag.save')),
					saved === true && h('span', { className: 'dshpurge-muted' }, t('tag.saved'))),
				h('textarea', {
					className: 'dshpurge-textarea',
					value: note,
					placeholder: t('note.placeholder'),
					'aria-label': t('note.placeholder'),
					onChange: (event) => setNote(event.target.value),
				}))
		}

		/**
		 * The retention-window form.
		 *
		 * @param props.days - the stored window.
		 * @param props.onSave - called with the edited number of days.
		 * @param props.onClean - runs a cleanup pass now.
		 * @param props.busy - a Host call is in flight.
		 * @param props.t - locale lookup.
		 * @returns the form.
		 */
		function AutoCleanForm({ days, onSave, onClean, busy, t }) {
			const [value, setValue] = useState(String(days ?? 0))
			return h('div', { className: 'dshpurge-toolbar' },
				h('label', { className: 'dshpurge-check' }, t('settings.autoCleanDays')),
				h('input', {
					className: 'dshpurge-input',
					type: 'number',
					min: 0,
					value,
					'aria-label': t('settings.autoCleanDays'),
					onChange: (event) => setValue(event.target.value),
				}),
				h(PurgeButton, {
					disabled: busy === true,
					onClick: () => onSave(Math.max(0, Math.trunc(Number(value) || 0))),
				}, t('settings.save')),
				h(PurgeButton, { disabled: busy === true, onClick: onClean }, t('settings.cleanNow')))
		}

		/**
		 * The `settings.section` page.
		 *
		 * Everything factual on it comes from the Host (`list`, `deleteMany`,
		 * `restore`, …). Titles are the exception: the Host's session header has
		 * no title field at all, so the display title is read from the Client
		 * catalog and the id is the fallback.
		 *
		 * @param props.managerStore - the page's view state.
		 * @param props.loadManager - pulls the Host's list.
		 * @param props.annotate - writes tags, note and priority.
		 * @param props.trashOne - moves one session to the trash.
		 * @param props.trashSelected - moves many, reporting each outcome.
		 * @param props.restoreEntry - restores one trash entry.
		 * @param props.purgeEntry - deletes one trash entry for good.
		 * @param props.emptyTrash - deletes every trash entry for good.
		 * @param props.saveSettings - stores the retention window.
		 * @param props.cleanNow - runs the retention pass.
		 * @param props.useSessions - catalog selector hook (titles live there).
		 * @param props.t - locale lookup.
		 * @returns the page.
		 */
		function SessionManagerPanel(props) {
			const {
				managerStore, loadManager, annotate, trashOne, trashSelected,
				restoreEntry, purgeEntry, emptyTrash, saveSettings, cleanNow, useSessions, t,
			} = props
			const view = useSyncExternalStore(managerStore.subscribe, managerStore.getSnapshot)
			// The shell mounts this page only while it is the selected section, so
			// the first mount is the moment to ask the Host for the list.
			useEffect(() => {
				if (managerStore.getSnapshot().phase === 'idle') loadManager()
			}, [])
			const byId = typeof useSessions === 'function' ? useSessions((state) => state.byId) : undefined
			const patch = (next) => managerStore.set({ ...managerStore.getSnapshot(), ...next })
			const titleOf = (sessionId) => byId?.[sessionId]?.displayTitle ?? sessionId

			const data = view.data
			const annotations = data?.annotations ?? {}
			const rows = visibleSessions(data?.sessions, { ...view, annotations }, titleOf)
			const selected = Array.isArray(view.selected) ? view.selected : []
			const selectable = rows.filter((row) => row.live !== true).map((row) => row.sessionId)
			const orphans = rows.filter((row) => row.orphan === true && row.live !== true).map((row) => row.sessionId)
			const trashRows = Array.isArray(data?.trash) ? data.trash : []
			const tagOptions = [...new Set(Object.values(annotations).flatMap((entry) => entry?.tags ?? []))].sort()
			const busy = view.busy === true

			const toggle = (sessionId, checked) => {
				const next = new Set(selected)
				if (checked === true) next.add(sessionId)
				else next.delete(sessionId)
				patch({ selected: [...next] })
			}

			return h('div', { className: 'dshpurge-panel' },
				h('h2', null, t('panel.title')),
				h('p', { className: 'dshpurge-intro' }, t('panel.intro')),

				// ---- sessions -------------------------------------------------
				h('div', { className: 'dshpurge-card' },
					h('h3', { className: 'dshpurge-card-title' }, t('list.title')),
					h('div', { className: 'dshpurge-toolbar' },
						h('input', {
							className: 'dshpurge-input',
							type: 'search',
							value: view.search ?? '',
							placeholder: t('filter.searchPlaceholder'),
							'aria-label': t('filter.search'),
							onChange: (event) => patch({ search: event.target.value }),
						}),
						h('select', {
							className: 'dshpurge-select',
							value: view.tag ?? '',
							'aria-label': t('filter.tag'),
							onChange: (event) => patch({ tag: event.target.value }),
						},
							h('option', { value: '' }, t('filter.tagAll')),
							tagOptions.map((tag) => h('option', { key: tag, value: tag }, tag))),
						h('select', {
							className: 'dshpurge-select',
							value: view.priority ?? '',
							'aria-label': t('filter.priority'),
							onChange: (event) => patch({ priority: event.target.value }),
						},
							h('option', { value: '' }, t('filter.priorityAll')),
							PRIORITY_LABELS.map((key, index) => h('option', { key, value: String(index) }, t(key)))),
						h('label', { className: 'dshpurge-check' },
							h('input', {
								type: 'checkbox',
								checked: view.includeSubagents === true,
								onChange: (event) => patch({ includeSubagents: event.target.checked }),
							}),
							t('filter.showSubagents')),
						h('label', { className: 'dshpurge-check' },
							h('input', {
								type: 'checkbox',
								checked: view.orphansOnly === true,
								onChange: (event) => patch({ orphansOnly: event.target.checked }),
							}),
							t('filter.showOrphansOnly')),
						h(PurgeButton, { disabled: busy, onClick: loadManager }, t('filter.refresh'))),
					h('div', { className: 'dshpurge-toolbar' },
						h(PurgeButton, {
							disabled: busy || selectable.length === 0,
							onClick: () => patch({ selected: selectable }),
						}, t('action.selectAll')),
						h(PurgeButton, {
							disabled: selected.length === 0,
							onClick: () => patch({ selected: [] }),
						}, t('action.selectNone')),
						h(PurgeButton, {
							disabled: busy || orphans.length === 0,
							onClick: () => patch({ selected: orphans }),
						}, t('action.selectOrphans')),
						h(PurgeButton, {
							danger: true,
							disabled: busy || selected.length === 0,
							onClick: () => trashSelected(selected),
						}, t('action.trashSelected'))),
					h('p', { className: 'dshpurge-muted' }, t('list.count', { count: rows.length, selected: selected.length })),
					view.result !== null && h('div', { className: 'dshpurge-status', role: 'status' },
						h('div', null, t('action.result', { ok: view.result.ok, failed: view.result.failed })),
						view.result.detail !== '' && h('div', { className: 'dshpurge-muted' },
							t('action.resultDetail', { detail: view.result.detail }))),
					view.phase === 'idle' || view.phase === 'loading'
						? h('p', { className: 'dshpurge-empty' }, t('filter.loading'))
						: rows.length === 0
							? h('p', { className: 'dshpurge-empty' }, t('list.empty'))
							: h('table', { className: 'dshpurge-table' },
								h('thead', null, h('tr', null,
									h('th', null, t('col.select')),
									h('th', null, t('col.session')),
									h('th', null, t('col.size')),
									h('th', null, t('col.created')),
									h('th', null, t('col.tags')),
									h('th', null, t('col.actions')))),
								h('tbody', null, rows.map((row) => h('tr', { key: row.sessionId },
									h('td', null, h('input', {
										type: 'checkbox',
										checked: selected.includes(row.sessionId),
										disabled: row.live === true,
										title: row.live === true ? t('action.selectRunning') : undefined,
										'aria-label': t('col.select'),
										onChange: (event) => toggle(row.sessionId, event.target.checked),
									})),
									h('td', null,
										h('div', { className: 'dshpurge-cell-title', title: titleOf(row.sessionId) }, titleOf(row.sessionId)),
										h('div', { className: 'dshpurge-muted' }, row.cwd ?? row.sessionId),
										h(SessionBadges, { row, t })),
									h('td', null, formatBytes(row.sizeBytes)),
									h('td', null, formatTime(row.createdAt)),
									h('td', null, h(AnnotationEditor, {
										sessionId: row.sessionId,
										annotation: annotations[row.sessionId],
										onSave: annotate,
										t,
									})),
									h('td', null, h('div', { className: 'dshpurge-row-actions' },
										h(PurgeButton, {
											disabled: busy || row.live === true,
											onClick: () => trashOne(row.sessionId),
										}, t('menu.deleteSession'))))))))),

				// ---- trash ----------------------------------------------------
				h('div', { className: 'dshpurge-card' },
					h('h3', { className: 'dshpurge-card-title' }, t('trash.title')),
					trashRows.length === 0
						? h('p', { className: 'dshpurge-empty' }, t('trash.empty'))
						: h(Fragment, null,
							h('p', { className: 'dshpurge-muted' }, t('trash.count', { count: trashRows.length })),
							h('table', { className: 'dshpurge-table' },
								h('thead', null, h('tr', null,
									h('th', null, t('col.session')),
									h('th', null, t('trash.trashedAt')),
									h('th', null, t('trash.size')),
									h('th', null, t('col.actions')))),
								h('tbody', null, trashRows.map((entry) => h('tr', { key: entry.entryId },
									h('td', null,
										h('div', { className: 'dshpurge-cell-title', title: entry.title ?? entry.sessionId }, entry.title ?? entry.sessionId),
										entry.hasSessionDir !== true && h('div', { className: 'dshpurge-muted' }, t('trash.missingMeta'))),
									h('td', null, formatTime(entry.trashedAt)),
									h('td', null, formatBytes(entry.sizeBytes)),
									h('td', null, h('div', { className: 'dshpurge-row-actions' },
										h(PurgeButton, { disabled: busy, onClick: () => restoreEntry(entry.entryId) }, t('trash.restore')),
										h(PurgeButton, {
											danger: true,
											disabled: busy,
											onClick: () => purgeEntry(entry.entryId),
										}, t('trash.purge'))))))))),
					h('div', { className: 'dshpurge-toolbar' },
						h(PurgeButton, {
							danger: true,
							disabled: busy || trashRows.length === 0,
							onClick: emptyTrash,
						}, t('trash.purgeAll')))),

				// ---- retention -------------------------------------------------
				h('div', { className: 'dshpurge-card' },
					h('h3', { className: 'dshpurge-card-title' }, t('settings.title')),
					h(AutoCleanForm, {
						days: data?.settings?.autoCleanDays ?? 0,
						onSave: saveSettings,
						onClean: cleanNow,
						busy,
						t,
					})),

				view.error !== null && h('div', { className: 'dshpurge-error', role: 'alert' },
					t('error.request', { message: view.error })))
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
.dshpurge-panel {
  display: flex; flex-direction: column; gap: 16px;
  max-width: 720px; color: var(--dsw-alias-label-primary);
}
.dshpurge-panel > h2 { margin: 0; font-size: 18px; line-height: 26px; font-weight: 600; }
.dshpurge-intro { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.dshpurge-card {
  display: flex; flex-direction: column; gap: 12px;
  padding: 16px; border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-2, transparent);
}
.dshpurge-card-title { margin: 0; font-size: 14px; line-height: 22px; font-weight: 600; }
.dshpurge-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dshpurge-input, .dshpurge-select, .dshpurge-textarea {
  box-sizing: border-box; min-height: 32px; padding: 5px 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px;
}
.dshpurge-input { flex: 1; min-width: 160px; }
.dshpurge-textarea { width: 100%; min-height: 64px; resize: vertical; }
.dshpurge-input:focus-visible, .dshpurge-select:focus-visible, .dshpurge-textarea:focus-visible {
  outline: none; border-color: var(--dsw-alias-border-l4, var(--dsw-alias-border-l3));
}
.dshpurge-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
.dshpurge-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.dshpurge-table th {
  text-align: left; font-weight: 500; color: var(--dsw-alias-label-secondary);
  padding: 6px 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.dshpurge-table td {
  padding: 6px 8px; vertical-align: top;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.dshpurge-cell-title { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
.dshpurge-taglist { display: flex; flex-wrap: wrap; gap: 4px; }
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
				'notice.detail': '这个会话当前还留在 DSH 进程的内存里：这个版本的存储没有提供驱逐接口，插件无法把它摘掉，所以这一行会一直列着，直到重启 DSH 才会消失。',
				'notice.action': '知道了',
				'cancel': '取消',
				'close': '关闭',
				'section.title': '会话管理',
				'section.nav': '会话管理',
				'panel.title': '会话管理',
				'panel.intro': '批量清理会话、查看每个会话占用的大小、给会话打标签和备注，并管理回收站。这里的标签、备注与优先级只保存在插件自己的状态文件里，不会写进会话日志，因此不会出现在模型的上下文里。',
				'filter.search': '搜索',
				'filter.searchPlaceholder': '按标题、路径或会话 id 过滤',
				'filter.tag': '标签',
				'filter.tagAll': '全部标签',
				'filter.priority': '优先级',
				'filter.priorityAll': '全部优先级',
				'filter.showSubagents': '包含子代理会话',
				'filter.showOrphansOnly': '只看孤儿会话',
				'filter.refresh': '刷新',
				'filter.loading': '正在读取…',
				'list.title': '会话',
				'list.count': '共 {count} 个，已选 {selected} 个',
				'list.empty': '没有符合条件的会话。',
				'col.select': '选择',
				'col.session': '会话',
				'col.size': '占用',
				'col.created': '创建时间',
				'col.tags': '标签 / 备注 / 优先级',
				'col.actions': '操作',
				'row.orphan': '孤儿',
				'row.live': '运行中',
				'row.subagent': '子代理',
				'tag.placeholder': '标签，用逗号分隔',
				'tag.save': '保存',
				'tag.saved': '已保存',
				'note.placeholder': '备注（只存在插件状态里）',
				'priority.none': '无',
				'priority.low': '低',
				'priority.normal': '中',
				'priority.high': '高',
				'action.selectAll': '全选',
				'action.selectNone': '取消全选',
				'action.selectOrphans': '选中全部孤儿',
				'action.trashSelected': '把选中的移到回收站',
				'action.trashing': '正在移动…',
				'action.result': '成功 {ok} 个，失败 {failed} 个。',
				'action.resultDetail': '失败：{detail}',
				'action.selectRunning': '不能选择运行中的会话',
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
				'settings.title': '自动清理',
				'settings.autoCleanDays': '回收站保留天数（0 = 不自动清理）',
				'settings.save': '保存设置',
				'settings.cleanNow': '立刻清理过期项',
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
				'notice.detail': 'This session is still held in the DSH process memory: this build of the store exposes no eviction API, so the plugin cannot detach it and the row will keep being listed until you restart DSH.',
				'notice.action': 'Got it',
				'cancel': 'Cancel',
				'close': 'Close',
				'section.title': 'Session manager',
				'section.nav': 'Session manager',
				'panel.title': 'Session manager',
				'panel.intro': 'Clean up sessions in bulk, see how much space each one takes, tag and annotate them, and manage the trash. Tags, notes and priorities are stored in the plugin’s own state file — never in a session log — so they never reach a model’s context.',
				'filter.search': 'Search',
				'filter.searchPlaceholder': 'Filter by title, path or session id',
				'filter.tag': 'Tag',
				'filter.tagAll': 'All tags',
				'filter.priority': 'Priority',
				'filter.priorityAll': 'All priorities',
				'filter.showSubagents': 'Include subagent sessions',
				'filter.showOrphansOnly': 'Only orphans',
				'filter.refresh': 'Refresh',
				'filter.loading': 'Loading…',
				'list.title': 'Sessions',
				'list.count': '{count} total, {selected} selected',
				'list.empty': 'No session matches these filters.',
				'col.select': 'Select',
				'col.session': 'Session',
				'col.size': 'Size',
				'col.created': 'Created',
				'col.tags': 'Tags / note / priority',
				'col.actions': 'Actions',
				'row.orphan': 'Orphan',
				'row.live': 'Running',
				'row.subagent': 'Subagent',
				'tag.placeholder': 'Tags, comma separated',
				'tag.save': 'Save',
				'tag.saved': 'Saved',
				'note.placeholder': 'Note (plugin state only)',
				'priority.none': 'None',
				'priority.low': 'Low',
				'priority.normal': 'Normal',
				'priority.high': 'High',
				'action.selectAll': 'Select all',
				'action.selectNone': 'Clear selection',
				'action.selectOrphans': 'Select all orphans',
				'action.trashSelected': 'Move selected to trash',
				'action.trashing': 'Moving…',
				'action.result': '{ok} succeeded, {failed} failed.',
				'action.resultDetail': 'Failed: {detail}',
				'action.selectRunning': 'A running session cannot be selected',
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
				'settings.title': 'Automatic cleanup',
				'settings.autoCleanDays': 'Keep trashed sessions for (days; 0 = never)',
				'settings.save': 'Save settings',
				'settings.cleanNow': 'Clean expired now',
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
				const managerStore = createManagerStore()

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

				/**
				 * Read one field out of the manager store without losing the rest.
				 *
				 * @param patch - the fields to change.
				 */
				const patchManager = (patch) => {
					managerStore.set({ ...managerStore.getSnapshot(), ...patch })
				}

				/**
				 * Pull everything the page shows from the Host.
				 *
				 * A failure is kept as text on the page rather than thrown: the
				 * panel is a long-lived seat, and an exception here would leave
				 * the user with an empty page and no reason for it.
				 */
				const loadManager = async () => {
					patchManager({ phase: 'loading', error: null })
					try {
						const payload = await requestAction('list')
						patchManager({
							phase: 'ready',
							data: {
								sessions: payload.sessions ?? [],
								annotations: payload.annotations ?? {},
								settings: payload.settings ?? {},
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

				const annotate = (sessionId, fields) => guarded(async () => {
					await requestAction('annotate', { sessionId, ...fields })
					await loadManager()
				})

				const trashOne = (sessionId) => guarded(async () => {
					await requestPurge(sessionId)
					patchManager({ result: { ok: 1, failed: 0, detail: '' } })
					await loadManager()
					const sessions = ctx.get('sessions')
					await sessions?.handleSessionRemoved?.(sessionId)
					await sessions?.refresh?.()
				})

				const trashSelected = (sessionIds) => guarded(async () => {
					const payload = await requestAction('deleteMany', { sessionIds })
					// The Host trashes what it can and reports the rest per row, so
					// the page must show both numbers instead of a bare failure.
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
					if (!confirmOnPage(ctx.locale.bind(NS)('trash.purgeConfirm'))) return
					await requestAction('purgeTrash', { entryId })
					await loadManager()
				})

				const emptyTrash = () => guarded(async () => {
					if (!confirmOnPage(ctx.locale.bind(NS)('trash.purgeConfirm'))) return
					await requestAction('emptyTrash', {})
					await loadManager()
				})

				const saveSettings = (days) => guarded(async () => {
					await requestAction('settings', { autoCleanDays: days })
					await loadManager()
				})

				const cleanNow = () => guarded(async () => {
					await requestAction('cleanTrash', {})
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

				// The settings page. A fresh id sits beside the shipped pages
				// rather than replacing one, and the shell mounts it only while
				// it is the selected section.
				const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (key) => key
				ctx.slots.inject('settings.section', () => ctx.slots.register({
					name: 'settings.section',
					id: SECTION_ID,
					// After every shipped page (the last is 20).
					order: 900,
					label: () => t('section.nav'),
					locale: NS,
					inject: () => ({
						managerStore,
						loadManager,
						annotate,
						trashOne,
						trashSelected,
						restoreEntry,
						purgeEntry,
						emptyTrash,
						saveSettings,
						cleanNow,
					}),
				}, SessionManagerPanel))
			},
		}
	},
})
