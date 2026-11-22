/** Tests for queue modtools auto-refresh. */

import {afterEach, beforeEach, describe, expect, it, vi,} from 'vitest'

import type {Module,} from '../../../framework/module'
import type {MassModerationSettings,} from '../settings'

const ModtoolsToolbar = vi.hoisted(() => vi.fn(() => null))
const provideLocation = vi.hoisted(() => vi.fn(() => vi.fn()))
const renderAtLocation = vi.hoisted(() =>
	vi.fn((location, _options, render,) => {
		if (location === 'queueToolbar') {
			const element = render({context: {kind: 'queue',}, target: document.createElement('div',),},)
			if (element && typeof element.type === 'function') {
				element.type(element.props,)
			}
		}
		return vi.fn()
	},)
)
const sortThings = vi.hoisted(() => vi.fn())

vi.mock('webextension-polyfill', () => ({
	default: {
		runtime: {sendMessage: vi.fn(),},
		storage: {local: {get: vi.fn().mockResolvedValue({},),},},
	},
}),)
vi.mock('../../../api/resources/modSubs', () => ({
	isModSub: vi.fn().mockResolvedValue(true,),
}),)
vi.mock('../../../api/resources/things', () => ({
	approveThing: vi.fn(),
	ignoreReports: vi.fn(),
	removeThing: vi.fn(),
}),)
vi.mock('../../../util/reddit/pageContext', () => ({
	isMod: true,
	isModpage: true,
	isModQueuePage: true,
	isSubCommentsPage: false,
	isUnmoderatedPage: false,
	postSite: '',
}),)
vi.mock('../components/ModtoolsToolbar', () => ({
	ModtoolsToolbar,
}),)
vi.mock('../../../dom/uiLocations', () => ({
	provideLocation,
	renderAtLocation,
}),)
vi.mock('./queueSorting', async (importOriginal,) => ({
	// Keep the real appendNewItems so the auto-refresh tick actually pins items into the DOM;
	// stub the reorganization functions so we can assert they are not triggered by a tick.
	...(await importOriginal<typeof import('./queueSorting')>()),
	groupBySubreddit: vi.fn(),
	sortThings,
	ungroupBySubreddit: vi.fn(),
}),)
vi.mock('./queueSidebarSorting', () => ({
	createSidebarSortHandlers: () => ({handleSortClick: null,}),
}),)
const formatRelativeTime = vi.hoisted(() => vi.fn((date: Date,) => `relative:${date.toISOString()}`))
vi.mock('../../../util/data/time', async (importOriginal,) => ({
	...(await importOriginal<typeof import('../../../util/data/time')>()),
	formatRelativeTime,
}),)
const updateCounters = vi.hoisted(() => vi.fn())
const getCounterState = vi.hoisted(() =>
	vi.fn(() => ({modqueueCount: 5, unmoderatedCount: 3, modmailCount: 0, modmailCategoryCount: {},}))
)
vi.mock('../../notifier/store', () => ({updateCounters, getCounterState,}),)
const getModuleSettingAsync = vi.hoisted(() => vi.fn().mockResolvedValue(false,))
vi.mock('../../../util/persistence/settings', () => ({getModuleSettingAsync,}),)
const getModLog = vi.hoisted(() => vi.fn().mockResolvedValue({items: [], cursor: null,},))
vi.mock('../../../api/resources/subreddits', () => ({getModLog,}),)
const negativeTextFeedback = vi.hoisted(() => vi.fn())
vi.mock('../../../store/feedback', () => ({negativeTextFeedback, positiveTextFeedback: vi.fn(),}),)

import {removeThing,} from '../../../api/resources/things'
import {emptyCriteria, type ItemState, type SelectFilterCriteria,} from '../schema'
import {createModtoolsHandlers,} from './queueModtools'

const settings: MassModerationSettings = {
	autoActivate: true,
	hideActionedItems: false,
	groupCommentsOnModPage: false,
	linkToQueues: false,
	reportsThreshold: 0,
	scoreThreshold: 0,
	expandReports: false,
	expandos: false,
	reportsOrder: 'age',
	reportsAscending: false,
	sortLocked: false,
	groupBySubreddit: false,
	autoRefresh: true,
	selectFilterMode: 'filter',
	selectFilterLast: '',
}

describe('queue modtools auto-refresh', () => {
	let autoRefreshTick: (() => Promise<void>) | undefined
	let onActionButton: ((type: string,) => Promise<number>) | undefined
	let onToggleReports: ((expanded: boolean,) => void) | undefined
	let onHideHandled: (() => void) | undefined
	const setHandledCount = vi.fn()
	const setSelectAll = vi.fn()
	// The toolbar's select/filter callbacks, captured from its props.
	let toolbar: {
		onFilterApply: (criteria: SelectFilterCriteria,) => void
		onFilterClear: () => void
		onSelectMatching: (criteria: SelectFilterCriteria, verb: string,) => void
		onSelectFilterPreview: (
			criteria: SelectFilterCriteria | null,
			mode: string,
		) => {matched: number; total: number}
	}

	beforeEach(() => {
		document.body.innerHTML = `
			<div id="siteTable" class="sitetable">
				<div class="thing link" data-fullname="t3_existing" data-subreddit="test">
					<p class="tagline"><time datetime="2026-06-07T10:00:00Z">1 hour ago</time></p>
					<div class="entry"></div>
				</div>
			</div>
		`
		autoRefreshTick = undefined
		onActionButton = undefined
		onToggleReports = undefined
		ModtoolsToolbar.mockImplementation((props,) => {
			autoRefreshTick = props.onAutoRefreshTick
			onActionButton = props.onActionButton
			onToggleReports = props.onToggleReports
			onHideHandled = props.onHideHandled
			toolbar = props
			props.onMount({
				setHiddenCount: vi.fn(),
				setHandledCount,
				setSelectAll,
				setSelectedCount: vi.fn(),
				triggerAutoRefresh: vi.fn(),
			},)
			return null
		},)
		provideLocation.mockClear()
		renderAtLocation.mockClear()
		sortThings.mockReset()
		getModLog.mockResolvedValue({items: [], cursor: null,},)
	},)

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.clearAllMocks()
	},)

	it('dispatches TBNewThings after inserting newly fetched queue items', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				text: async () => `
				<div id="siteTable" class="sitetable">
					<div class="thing link" data-fullname="t3_new" data-subreddit="test">
						<p class="tagline"><time class="live-timestamp" datetime="2026-06-07T11:00:00Z">just now</time></p>
						<div class="entry"></div>
					</div>
					<div class="thing link" data-fullname="t3_existing" data-subreddit="test"></div>
				</div>
			`,
			},),
		)
		const onNewThings = vi.fn()
		window.addEventListener('TBNewThings', onNewThings,)
		try {
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			// Ignore the resort that runs during initial setup; we only care about the tick.
			sortThings.mockClear()

			await autoRefreshTick?.()

			const inserted = document.querySelector<HTMLElement>('[data-fullname="t3_new"]',)
			expect(inserted,).not.toBeNull()
			expect(inserted?.classList.contains('mte-processed',),).toBe(true,)
			expect(onNewThings,).toHaveBeenCalledOnce()

			// New items are pinned in a bottom "New Items" section, not resorted into the queue.
			const siteTable = document.querySelector('#siteTable',)!
			const section = siteTable.querySelector(':scope > .toolbox-new-items-group',)
			expect(section?.contains(inserted!,),).toBe(true,)
			expect(siteTable.lastElementChild,).toBe(section,)
			expect(sortThings,).not.toHaveBeenCalled()
		} finally {
			window.removeEventListener('TBNewThings', onNewThings,)
		}
	})

	it('recomputes the relative timestamp of inserted items from their datetime attribute', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				text: async () => `
				<div id="siteTable" class="sitetable">
					<div class="thing link" data-fullname="t3_new" data-subreddit="test">
						<p class="tagline"><time class="live-timestamp" datetime="2026-06-07T11:00:00Z">stale</time></p>
						<div class="entry"></div>
					</div>
					<div class="thing link" data-fullname="t3_existing" data-subreddit="test"></div>
				</div>
			`,
			},),
		)
		createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await autoRefreshTick?.()

		// The inserted item's server-rendered text ('stale') is replaced with a freshly computed
		// relative time derived from the absolute datetime; the original page item is left to Reddit.
		const insertedTime = document.querySelector<HTMLElement>('[data-fullname="t3_new"] time.live-timestamp',)
		expect(formatRelativeTime,).toHaveBeenCalledWith(new Date('2026-06-07T11:00:00Z',),)
		expect(insertedTime?.textContent,).toBe('relative:2026-06-07T11:00:00.000Z',)
		expect(document.querySelector<HTMLElement>('[data-fullname="t3_new"]',)?.classList.contains(
			'toolbox-mm-inserted',
		),).toBe(true,)
	})

	it('refreshes previously inserted timestamps on a later tick that adds no new items', async () => {
		// First tick inserts an item; a stubbed datetime well in the past so we can detect re-compute.
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				text: async () => `
				<div id="siteTable" class="sitetable">
					<div class="thing link" data-fullname="t3_new" data-subreddit="test">
						<p class="tagline"><time class="live-timestamp" datetime="2026-06-07T11:00:00Z">stale</time></p>
						<div class="entry"></div>
					</div>
					<div class="thing link" data-fullname="t3_existing" data-subreddit="test"></div>
				</div>
			`,
			},),
		)
		createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await autoRefreshTick?.()

		// Subsequent tick returns only already-present items, so nothing new is inserted.
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue({
				ok: true,
				text: async () => `
				<div id="siteTable" class="sitetable">
					<div class="thing link" data-fullname="t3_new" data-subreddit="test"></div>
					<div class="thing link" data-fullname="t3_existing" data-subreddit="test"></div>
				</div>
			`,
			},),
		)
		// Manually stale the inserted timestamp to prove the next tick refreshes it again.
		document.querySelector<HTMLElement>('[data-fullname="t3_new"] time.live-timestamp',)!.textContent = 'frozen'
		formatRelativeTime.mockClear()

		await autoRefreshTick?.()

		expect(formatRelativeTime,).toHaveBeenCalledWith(new Date('2026-06-07T11:00:00Z',),)
		const insertedTime = document.querySelector<HTMLElement>('[data-fullname="t3_new"] time.live-timestamp',)
		expect(insertedTime?.textContent,).toBe('relative:2026-06-07T11:00:00.000Z',)
	})

	/** Waits for the async approveOnIgnore setting fetch (and its `.then`) to settle. */
	async function flushSettings () {
		await new Promise((resolve,) => setTimeout(resolve, 0,))
	}

	function setQueueHtml (action: string,) {
		document.body.innerHTML = `
			<div id="siteTable" class="sitetable">
				<div class="thing link" data-fullname="t3_x" data-subreddit="test">
					<div class="big-mod-buttons"><span>
						<a class="pretty-button neutral" data-event-action="${action}">${action}</a>
					</span></div>
				</div>
			</div>
		`
	}

	it('decrements the modbar modqueue count when an item is approved via a pretty-button', () => {
		setQueueHtml('approve',)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		handlers.handlePrettyButton(document.querySelector('.pretty-button',)!,)

		expect(updateCounters,).toHaveBeenCalledWith({modqueueCount: 4,},)
	})

	it('does not change the modbar count when ignoring reports without auto-approve', async () => {
		getModuleSettingAsync.mockResolvedValue(false,)
		setQueueHtml('ignorereports',)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await flushSettings()

		handlers.handlePrettyButton(document.querySelector('.pretty-button',)!,)

		expect(updateCounters,).not.toHaveBeenCalled()
	})

	it('decrements the modbar count when ignoring reports with auto-approve enabled', async () => {
		getModuleSettingAsync.mockResolvedValue(true,)
		setQueueHtml('ignorereports',)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await flushSettings()

		handlers.handlePrettyButton(document.querySelector('.pretty-button',)!,)

		expect(getModuleSettingAsync,).toHaveBeenCalledWith('BetterButtons', 'approveOnIgnore', false,)
		expect(updateCounters,).toHaveBeenCalledWith({modqueueCount: 4,},)
	})

	function removedEvent (thingId: string, spam = false,) {
		return new CustomEvent('TB_THING_REMOVED', {detail: {thingId, spam,},},)
	}

	it('hides an item removed through removal reasons when hide-after-action is on', () => {
		setQueueHtml('remove',)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, {
			...settings,
			hideActionedItems: true,
		},)

		handlers.handleThingRemoved(removedEvent('t3_x',),)

		const thing = document.querySelector('.thing',)!
		expect(thing.classList.contains('toolbox-mm-hidden',),).toBe(true,)
		expect(updateCounters,).toHaveBeenCalledWith({modqueueCount: 4,},)
	})

	it('colors an item removed through removal reasons when hide-after-action is off', () => {
		setQueueHtml('remove',)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		handlers.handleThingRemoved(removedEvent('t3_x', true,),)

		const thing = document.querySelector('.thing',)!
		expect(thing.classList.contains('toolbox-mm-hidden',),).toBe(false,)
		expect(thing.classList.contains('spammed',),).toBe(true,)
	})

	it('ignores a removal event for an item that was already counted', () => {
		setQueueHtml('remove',)
		document.querySelector('.thing',)!.classList.add('toolbox-modlog-actioned',)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, {
			...settings,
			hideActionedItems: true,
		},)

		handlers.handleThingRemoved(removedEvent('t3_x',),)

		expect(document.querySelector('.thing',)!.classList.contains('toolbox-mm-hidden',),).toBe(false,)
		expect(updateCounters,).not.toHaveBeenCalled()
	})

	it('hides an item whose mod-log entry predates the queue render when it is removed', async () => {
		// e.g. a comment AutoModerator filtered: the queue renders with a removal already in the log,
		// which the baseline sync records - that must not be mistaken for "already counted".
		setQueueHtml('remove',)
		getModLog.mockResolvedValue({
			items: [{data: {target_fullname: 't3_x', action: 'removelink', mod: 'AutoModerator',},},],
			cursor: null,
		},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, {
			...settings,
			hideActionedItems: true,
		},)
		await handlers.syncModlogActions()
		expect(updateCounters,).not.toHaveBeenCalled()

		handlers.handleThingRemoved(removedEvent('t3_x',),)

		expect(document.querySelector('.thing',)!.classList.contains('toolbox-mm-hidden',),).toBe(true,)
		expect(updateCounters,).toHaveBeenCalledWith({modqueueCount: 4,},)
	})

	it('decrements the modbar count by the number of items actioned via the toolbar', async () => {
		document.body.innerHTML = `
			<div id="siteTable" class="sitetable">
				<div class="thing link" data-fullname="t3_a" data-subreddit="test">
					<input type="checkbox" class="toolbox-mm-checkbox" checked>
				</div>
				<div class="thing link" data-fullname="t3_b" data-subreddit="test">
					<input type="checkbox" class="toolbox-mm-checkbox" checked>
				</div>
			</div>
		`
		createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await onActionButton?.('negative',)

		expect(updateCounters,).toHaveBeenCalledWith({modqueueCount: 3,},)
	})

	it('refuses the whole batch and performs no actions when an item\'s subreddit can\'t be resolved', async () => {
		// An item with no data-subreddit on a multi-sub queue (postSite is '' here) can't be
		// proven to be outside a trainee's sandbox, so the batch must be refused outright rather
		// than silently actioning the unlabeled item for real.
		document.body.innerHTML = `
			<div id="siteTable" class="sitetable">
				<div class="thing link" data-fullname="t3_a" data-subreddit="test">
					<input type="checkbox" class="toolbox-mm-checkbox" checked>
				</div>
				<div class="thing link" data-fullname="t3_b">
					<input type="checkbox" class="toolbox-mm-checkbox" checked>
				</div>
			</div>
		`
		createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		const actionedCount = await onActionButton?.('negative',)

		expect(actionedCount,).toBe(0,)
		expect(removeThing,).not.toHaveBeenCalled()
		expect(negativeTextFeedback,).toHaveBeenCalled()
		expect(updateCounters,).not.toHaveBeenCalled()
	})

	function setBigModQueueHtml () {
		document.body.innerHTML = `
			<div id="siteTable" class="sitetable">
				<div class="thing link" data-fullname="t3_x" data-subreddit="test">
					<div class="entry">
						<span class="big-mod-buttons"><span role="radiogroup">
							<a class="pretty-button negative" data-event-action="spam">spam</a>
							<a class="pretty-button neutral" data-event-action="remove">remove</a>
							<a class="pretty-button positive" data-event-action="approve">approve</a>
						</span></span>
					</div>
				</div>
			</div>
		`
	}

	it('colors and relabels a queue item removed by another mod, and updates the count', async () => {
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await handlers.syncModlogActions()

		getModLog.mockResolvedValue({
			items: [{data: {target_fullname: 't3_x', action: 'removelink', mod: 'otheruser',},},],
			cursor: null,
		},)
		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('removed',),).toBe(true,)
		expect(thing.classList.contains('toolbox-modlog-actioned',),).toBe(true,)
		// The matching `.neutral` remove button is relabeled in place; the buttons stay clickable.
		const removeButton = document.querySelector('.big-mod-buttons .pretty-button.neutral',)!
		expect(removeButton.textContent,).toBe('Removed by otheruser',)
		expect(removeButton.classList.contains('toolbox-modlog-action-status',),).toBe(true,)
		expect(document.querySelectorAll('.big-mod-buttons .pretty-button',),).toHaveLength(3,)
		expect(updateCounters,).toHaveBeenCalledWith({modqueueCount: 4,},)
	})

	it('marks a spammed item as spammed and an approved item as approved', async () => {
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await handlers.syncModlogActions()

		getModLog.mockResolvedValue({
			items: [{data: {target_fullname: 't3_x', action: 'spamlink', mod: 'spamcop',},},],
			cursor: null,
		},)
		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('spammed',),).toBe(true,)
		// The matching `.negative` spam button is relabeled in place and stays present.
		const spamButton = document.querySelector('.big-mod-buttons .pretty-button.negative',)!
		expect(spamButton.textContent,).toBe('Spammed by spamcop',)
		expect(document.querySelectorAll('.big-mod-buttons .pretty-button',),).toHaveLength(3,)
	})

	it('leaves items absent from the mod log untouched and does not change the count', async () => {
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('toolbox-modlog-actioned',),).toBe(false,)
		expect(document.querySelector('.big-mod-buttons .pretty-button',),).not.toBeNull()
		expect(updateCounters,).not.toHaveBeenCalled()
	})

	it('does not re-count an item already reconciled on a prior run', async () => {
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await handlers.syncModlogActions()

		getModLog.mockResolvedValue({
			items: [{data: {target_fullname: 't3_x', action: 'removelink', mod: 'otheruser',},},],
			cursor: null,
		},)
		await handlers.syncModlogActions()
		await handlers.syncModlogActions()

		// The decrement happened only once, on the first reconcile.
		expect(updateCounters,).toHaveBeenCalledTimes(1,)
	})

	it('leaves an item the mod log already described when it was first seen untouched', async () => {
		// Most of the queue is there because AutoModerator, the spam filter, or reddit already removed
		// it; the page is rendered with that state, so those log entries must not be replayed as fresh
		// actions - doing so recolored unrelated items and relabeled their remove buttons.
		setBigModQueueHtml()
		getModLog.mockResolvedValue({
			items: [{data: {target_fullname: 't3_x', action: 'removelink', mod: 'reddit',},},],
			cursor: null,
		},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await handlers.syncModlogActions()
		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('removed',),).toBe(false,)
		const removeButton = document.querySelector('.big-mod-buttons .pretty-button.neutral',)!
		expect(removeButton.textContent,).toBe('remove',)
		expect(updateCounters,).not.toHaveBeenCalled()
	})

	/** A removal logged by `mod`, `secondsFromPageLoad` after the page started loading. */
	function loggedRemoval (mod: string, secondsFromPageLoad: number,) {
		return {
			data: {
				target_fullname: 't3_x',
				action: 'removelink',
				mod,
				created_utc: performance.timeOrigin / 1000 + secondsFromPageLoad,
			},
		}
	}

	it('treats a human mod action logged after the page loaded as handled, even on first sight', async () => {
		// The queue listing was generated just before another mod removed the item (#59).
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [loggedRemoval('othermod', 2,),], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('removed',),).toBe(true,)
		expect(thing.classList.contains('toolbox-modlog-handled-elsewhere',),).toBe(true,)
		// Faded, not hidden: hiding waits for the "hide handled" button so the page doesn't jump.
		expect(thing.classList.contains('toolbox-mm-hidden',),).toBe(false,)
		expect(setHandledCount,).toHaveBeenLastCalledWith(1,)
	})

	it('ignores automated actors logged after the page loaded on first sight', async () => {
		// A slow client clock can make a fresh AutoModerator filter look newer than the page.
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [loggedRemoval('AutoModerator', 2,),], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('removed',),).toBe(false,)
		expect(thing.classList.contains('toolbox-modlog-handled-elsewhere',),).toBe(false,)
	})

	it('leaves a human mod action logged before the page loaded alone on first sight', async () => {
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [loggedRemoval('othermod', -600,),], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

		await handlers.syncModlogActions()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('toolbox-modlog-handled-elsewhere',),).toBe(false,)
	})

	it('hides handled items only when the toolbar button asks', async () => {
		setBigModQueueHtml()
		getModLog.mockResolvedValue({items: [loggedRemoval('othermod', 2,),], cursor: null,},)
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		await handlers.syncModlogActions()

		onHideHandled!()

		const thing = document.querySelector<HTMLElement>('[data-fullname="t3_x"]',)!
		expect(thing.classList.contains('toolbox-mm-hidden',),).toBe(true,)
		expect(setHandledCount,).toHaveBeenLastCalledWith(0,)
	})

	it('toggles the reports-expanded class on the site table from the toolbar', () => {
		createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		const siteTable = document.querySelector('#siteTable',)!

		onToggleReports?.(true,)
		expect(siteTable.classList.contains('toolbox-reports-expanded',),).toBe(true,)

		onToggleReports?.(false,)
		expect(siteTable.classList.contains('toolbox-reports-expanded',),).toBe(false,)
	})

	it('removes the mass-moderation body class on cleanup', async () => {
		const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
		expect(document.body.classList.contains('toolbox-mm-active',),).toBe(true,)

		await handlers.cleanup()

		// Left behind, this keeps reddit's own .menuarea sort bar hidden with no toolbar to replace it.
		expect(document.body.classList.contains('toolbox-mm-active',),).toBe(false,)
	})
	describe('select panel', () => {
		const commentsOnly = (): SelectFilterCriteria => ({...emptyCriteria(), types: ['comment',],})

		function setMixedQueue () {
			document.body.innerHTML = `
				<div id="siteTable" class="sitetable">
					<div class="thing link self" data-fullname="t3_post" data-subreddit="test" data-author="alice">
						<input type="checkbox" class="toolbox-mm-checkbox" checked>
					</div>
					<div class="thing comment" data-fullname="t1_one" data-subreddit="test" data-author="bob">
						<input type="checkbox" class="toolbox-mm-checkbox">
					</div>
					<div class="thing comment" data-fullname="t1_two" data-subreddit="test" data-author="carol">
						<input type="checkbox" class="toolbox-mm-checkbox">
					</div>
				</div>
			`
		}

		const item = (fullname: string,) => document.querySelector<HTMLElement>(`[data-fullname="${fullname}"]`,)!
		const checkbox = (fullname: string,) => item(fullname,).querySelector<HTMLInputElement>('input',)!

		it('hides and unchecks the items a filter excludes, and clearing it shows them again', () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

			toolbar.onFilterApply(commentsOnly(),)

			expect(item('t3_post',).classList.contains('toolbox-mm-filtered',),).toBe(true,)
			expect(checkbox('t3_post',).checked,).toBe(false,)
			expect(item('t1_one',).classList.contains('toolbox-mm-filtered',),).toBe(false,)
			// The filter is separate from manual hiding, so "unhide all" doesn't undo it.
			expect(item('t3_post',).classList.contains('toolbox-mm-hidden',),).toBe(false,)

			toolbar.onFilterClear()

			expect(document.querySelector('.toolbox-mm-filtered',),).toBeNull()
		})

		const withState = (state: ItemState, negateStates = false,): SelectFilterCriteria => ({
			...emptyCriteria(),
			states: [state,],
			negateStates,
		})
		const matchesOf = (state: ItemState,) => toolbar.onSelectFilterPreview(withState(state,), 'select',).matched
		const isFiltered = (fullname: string,) => item(fullname,).classList.contains('toolbox-mm-filtered',)

		it('re-tests an item against the standing filter when it is actioned', () => {
			setBigModQueueHtml()
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(withState('approved', true,),)
			expect(isFiltered('t3_x',),).toBe(false,)

			handlers.handlePrettyButton(document.querySelector('.positive',)!,)
			expect(isFiltered('t3_x',),).toBe(true,)

			handlers.handlePrettyButton(document.querySelector('.negative',)!,)
			expect(isFiltered('t3_x',),).toBe(false,)
		})

		it('re-tests an item against the standing filter when the mod log shows it was handled', async () => {
			setBigModQueueHtml()
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			await handlers.syncModlogActions()
			toolbar.onFilterApply(withState('handledElsewhere', true,),)
			expect(isFiltered('t3_x',),).toBe(false,)

			getModLog.mockResolvedValue({items: [loggedRemoval('othermod', 2,),], cursor: null,},)
			await handlers.syncModlogActions()

			expect(isFiltered('t3_x',),).toBe(true,)
			// Already out of sight, so there is nothing left for "hide handled" to do.
			expect(setHandledCount,).toHaveBeenLastCalledWith(0,)
		})

		it('re-tests bulk-actioned items against the standing filter', async () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(withState('removed', true,),)

			await onActionButton?.('neutral',)

			expect(isFiltered('t3_post',),).toBe(true,)
			expect(checkbox('t3_post',).checked,).toBe(false,)
			expect(isFiltered('t1_one',),).toBe(false,)
		})

		it('does not count everything as selected when the filter hides every item', () => {
			setMixedQueue()
			// The filter leaves nothing on screen, which jsdom only sees through the stylesheet.
			const style = document.createElement('style',)
			style.textContent = '.toolbox-mm-filtered { display: none; }'
			document.body.append(style,)
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

			toolbar.onFilterApply({...emptyCriteria(), users: {value: 'nobody', negate: false,},},)

			expect(setSelectAll,).toHaveBeenLastCalledWith(false, false,)
		})

		it('reads an ignored report as ignored, not removed', () => {
			setBigModQueueHtml()
			const toggle = document.createElement('a',)
			toggle.className = 'pretty-button neutral pressed'
			toggle.dataset.eventAction = 'ignorereports'
			document.querySelector('.big-mod-buttons',)!.append(toggle,)
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

			handlers.handlePrettyButton(toggle,)
			expect([matchesOf('ignored',), matchesOf('removed',),],).toEqual([1, 0,],)

			toggle.classList.remove('pressed',)
			handlers.handlePrettyButton(toggle,)
			expect(matchesOf('ignored',),).toBe(0,)
		})

		it('reads bulk-ignored reports as ignored, not removed', async () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

			await onActionButton?.('ignore',)

			expect([matchesOf('ignored',), matchesOf('removed',),],).toEqual([1, 0,],)
		})

		it('records how an item was resolved even when hiding it', () => {
			setBigModQueueHtml()
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, {
				...settings,
				hideActionedItems: true,
			},)

			handlers.handlePrettyButton(document.querySelector('.positive',)!,)
			expect(matchesOf('approved',),).toBe(0,)

			item('t3_x',).classList.remove('toolbox-mm-hidden',)
			expect(matchesOf('approved',),).toBe(1,)
		})

		it('reads an item approved and then removed through removal reasons as removed', () => {
			setBigModQueueHtml()
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			handlers.handlePrettyButton(document.querySelector('.positive',)!,)

			handlers.handleThingRemoved(removedEvent('t3_x',),)

			expect([matchesOf('approved',), matchesOf('removed',),],).toEqual([0, 1,],)
			// Still only counted once.
			expect(updateCounters,).toHaveBeenCalledOnce()
		})

		it('remembers the applied criteria', () => {
			setMixedQueue()
			const set = vi.fn()
			createModtoolsHandlers({set,} as unknown as Module, settings,)

			toolbar.onFilterApply(commentsOnly(),)

			expect(set,).toHaveBeenCalledWith('selectFilterLast', JSON.stringify(commentsOnly(),),)
		})

		it('applies the standing filter to items an auto-refresh inserts', async () => {
			setMixedQueue()
			vi.stubGlobal(
				'fetch',
				vi.fn().mockResolvedValue({
					ok: true,
					text: async () => `
					<div id="siteTable" class="sitetable">
						<div class="thing link self" data-fullname="t3_newpost" data-subreddit="test"></div>
						<div class="thing comment" data-fullname="t1_newcomment" data-subreddit="test"></div>
					</div>
				`,
				},),
			)
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(commentsOnly(),)

			await autoRefreshTick?.()

			expect(item('t3_newpost',).classList.contains('toolbox-mm-filtered',),).toBe(true,)
			expect(item('t1_newcomment',).classList.contains('toolbox-mm-filtered',),).toBe(false,)
		})

		it('never bulk-actions an item the filter hides, even if it is still checked', async () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(commentsOnly(),)
			// Re-check the filtered post behind the filter's back.
			checkbox('t3_post',).checked = true
			checkbox('t1_one',).checked = true

			await onActionButton?.('neutral',)

			expect(removeThing,).toHaveBeenCalledOnce()
			expect(removeThing,).toHaveBeenCalledWith('t1_one', false,)
		})

		it('replaces, adds to, and removes from the selection', () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			const bob = {...emptyCriteria(), users: {value: 'bob', negate: false,},}

			toolbar.onSelectMatching(commentsOnly(), 'replace',)
			expect([checkbox('t3_post',).checked, checkbox('t1_one',).checked, checkbox('t1_two',).checked,],)
				.toEqual([false, true, true,],)

			toolbar.onSelectMatching(bob, 'deselect',)
			expect([checkbox('t3_post',).checked, checkbox('t1_one',).checked, checkbox('t1_two',).checked,],)
				.toEqual([false, false, true,],)

			toolbar.onSelectMatching({...emptyCriteria(), types: ['textPost',],}, 'add',)
			expect([checkbox('t3_post',).checked, checkbox('t1_one',).checked, checkbox('t1_two',).checked,],)
				.toEqual([true, false, true,],)
		})

		it('does not select items the filter hides', () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(commentsOnly(),)

			toolbar.onSelectMatching({...emptyCriteria(), users: {value: 'alice, bob', negate: false,},}, 'replace',)

			expect(checkbox('t3_post',).checked,).toBe(false,)
			expect(checkbox('t1_one',).checked,).toBe(true,)
		})

		it('outlines and counts matches while previewing, and clears the outline on close', () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

			expect(toolbar.onSelectFilterPreview(commentsOnly(), 'filter',),).toEqual({matched: 2, total: 3,},)
			expect(document.querySelectorAll('.toolbox-mm-filter-preview',).length,).toBe(2,)

			toolbar.onSelectFilterPreview(null, 'filter',)
			expect(document.querySelector('.toolbox-mm-filter-preview',),).toBeNull()
		})

		it('previews a selection against only the items the filter leaves visible', () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(commentsOnly(),)

			expect(toolbar.onSelectFilterPreview(emptyCriteria(), 'select',).total,).toBe(2,)
			expect(toolbar.onSelectFilterPreview(emptyCriteria(), 'filter',).total,).toBe(3,)
		})

		it('outlines nothing while no criteria are set', () => {
			setMixedQueue()
			createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)

			expect(toolbar.onSelectFilterPreview(emptyCriteria(), 'filter',),).toEqual({matched: 0, total: 3,},)
			expect(document.querySelector('.toolbox-mm-filter-preview',),).toBeNull()
		})

		it('does not select an item from a synthetic click on its entry, such as opening an expando', () => {
			setMixedQueue()
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			const entry = document.createElement('div',)
			item('t1_one',).append(entry,)
			const event = new MouseEvent('click', {bubbles: true,},)
			Object.defineProperty(event, 'target', {value: entry,},)

			handlers.handleThingEntry(entry, event,)

			expect(checkbox('t1_one',).checked,).toBe(false,)
		})

		it('removes its classes on cleanup', async () => {
			setMixedQueue()
			const handlers = createModtoolsHandlers({set: vi.fn(),} as unknown as Module, settings,)
			toolbar.onFilterApply(commentsOnly(),)
			toolbar.onSelectFilterPreview(commentsOnly(), 'filter',)

			await handlers.cleanup()

			expect(document.querySelector('.toolbox-mm-filtered, .toolbox-mm-filter-preview',),).toBeNull()
		})
	})
})
