/** Tests for createRemovalReasonsHandlers. */

import type {ReactElement,} from 'react'
import {act,} from 'react'
import {createRoot, type Root,} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, it, vi,} from 'vitest'

const platform = vi.hoisted(() => ({isOldReddit: true,}))
const showRemovalReasonsOverlay = vi.hoisted(() => vi.fn(() => vi.fn()))
const getApiThingInfo = vi.hoisted(() => vi.fn())
const getConfig = vi.hoisted(() => vi.fn())
const getThingFromDescendant = vi.hoisted(() => vi.fn((element: Element,) => element.closest('.thing',)))
const removeThing = vi.hoisted(() => vi.fn())
const getNativeRemovalReasons = vi.hoisted(() => vi.fn())
const syncNativeReasons = vi.hoisted(() => vi.fn())
const negativeTextFeedback = vi.hoisted(() => vi.fn())
const getSubredditAbout = vi.hoisted(() => vi.fn())
const getSubredditRules = vi.hoisted(() => vi.fn())
// The General Settings classic look; off unless a test turns it on
const classicTheme = vi.hoisted(() => ({enabled: false,}))
// Renderer registry for the uiLocations mock — keyed by location name.
const uiLocMock = vi.hoisted(() => ({renderers: new Map<string, (...args: unknown[]) => unknown>(),}))

vi.mock('webextension-polyfill', () => ({
	default: {runtime: {getURL: (path: string,) => `chrome-extension://fake/${path}`,},},
}),)

vi.mock('../../dom/oldReddit/things', async (importOriginal,) => ({
	...await importOriginal<typeof import('../../dom/oldReddit/things')>(),
	getThingFromDescendant,
}),)

vi.mock('../../dom/shreddit/things', async (importOriginal,) => ({
	...await importOriginal<typeof import('../../dom/shreddit/things')>(),
	getThingFromDescendant,
	subredditFromPermalink: vi.fn((permalink: string,) => permalink.match(/^\/r\/([^/]+)/,)?.[1] ?? ''),
}),)

vi.mock('../../util/infra/platform', () => ({
	RedditPlatform: {Old: 'old', Shreddit: 'shreddit',},
	get isOldReddit () {
		return platform.isOldReddit
	},
}),)

vi.mock('../../util/reddit/thingInfo', () => ({
	getApiThingInfo,
}),)

// Keep pageDetails real, but force a known page subreddit so the data-subreddit
// fallback in the shift-remove paths can be exercised.
vi.mock('../../util/reddit/pageContext', async (importOriginal,) => ({
	...await importOriginal<typeof import('../../util/reddit/pageContext')>(),
	postSite: 'testsub',
}),)

vi.mock('../../api/resources/things', () => ({
	getThingInfo: vi.fn(),
	removeThing,
}),)

vi.mock('../config/moduleapi', () => ({
	getConfig,
}),)

vi.mock('../../api/resources/removalReasons', () => ({
	getNativeRemovalReasons,
}),)

vi.mock('../../api/resources/subreddits', () => ({getSubredditAbout, getSubredditRules,}),)
// The wiki layout resolver (reached through the real wiki modules) imports me.ts,
// whose module-level user-details fetch would reject without a browser runtime.
vi.mock('../../api/resources/me', () => ({getCurrentUser: () => Promise.resolve('testmod',),}),)
vi.mock('./features/syncNativeReasons', () => ({
	syncNativeReasons,
}),)

vi.mock('../../store/feedback', () => ({
	negativeTextFeedback,
}),)

// Personal usernote-requirement settings: return each setting's default so the
// overlay's "leave usernote" gating is computed without touching storage.
vi.mock('../../util/persistence/settings', () => ({
	getModuleSettingAsync: vi.fn(async (_moduleID: string, _setting: string, defaultVal: unknown,) => defaultVal),
	getSettingAsync: vi.fn(async (moduleID: string, setting: string, defaultVal: unknown,) =>
		moduleID === 'GenSettings' && setting === 'classicTheme' ? classicTheme.enabled : defaultVal
	),
}),)

vi.mock('./components/RemovalReasonsOverlay', () => ({
	showRemovalReasonsOverlay,
}),)

// Synchronous stub: immediately renders React elements as plain DOM so tests can
// inspect the result without needing act() or awaiting microtasks.
vi.mock('../../dom/uiLocations', () => ({
	provideLocation: vi.fn((location: string, slot: Element, context: unknown,) => {
		const render = uiLocMock.renderers.get(location,)
		if (render) {
			const element = render({context, target: slot,},) as {type: string; props: Record<string, unknown>} | null
			if (element && typeof element.type === 'string') {
				const el = document.createElement(element.type,)
				for (const [key, val,] of Object.entries(element.props,)) {
					if (key === 'children') { el.textContent = String(val,) }
					else if (key === 'className') { el.className = String(val,) }
					else if (key.startsWith('data-',)) { el.setAttribute(key, String(val,),) }
				}
				slot.appendChild(el,)
			}
		}
		return vi.fn(() => slot.remove())
	},),
	renderAtLocation: vi.fn((location: string, _options: unknown, render: (...args: unknown[]) => unknown,) => {
		uiLocMock.renderers.set(location, render,)
		return vi.fn()
	},),
}),)

import {pageDetails,} from '../../util/reddit/pageContext'
import {createRemovalReasonsHandlers, injectRemoveButton,} from './dom'
import {ONE_CLICK_SPAM_CLASS,} from './overlayOpener'
import {settings as settingDefs,} from './settings'
import type {RemovalReasonsSettings,} from './settings'

const handlerSettings: RemovalReasonsSettings = {
	alwaysShow: true,
	nativeReasonsFallback: false,
	commentReasons: true,
	customRemovalReason: 'Custom reason',
	displayMode: 'Popup',
	silentRemoveDeletedUsers: false,
	reasonType: 'reply_with_a_comment_to_the_item_that_is_removed',
	reasonAsSub: false,
	reasonAutoArchive: false,
	reasonSticky: false,
	reasonCommentAsSubreddit: false,
	actionLock: false,
	actionLockComment: false,
	disableRemoveButton: false,
	preselectSuggestedReasons: true,
	lockReasonOrder: false,
}

function setRemovalConfig () {
	getConfig.mockResolvedValue({
		removalReasons: {
			pmsubject: '',
			logreason: '',
			header: '',
			footer: '',
			logsub: '',
			logtitle: '',
			reasons: [{
				text: 'Rule reason',
				title: '',
				removePosts: true,
				removeComments: true,
				flairText: '',
				flairCSS: '',
			},],
		},
	},)
}

function setThingInfo (kind = 'submission',) {
	getApiThingInfo.mockResolvedValue({
		subreddit: 'testsub',
		id: kind === 'comment' ? 't1_comment' : 't3_post',
		user: 'testuser',
		title: 'Test title',
		kind,
		mod: 'testmod',
		permalink: 'https://reddit.test/item',
		postlink: 'https://reddit.test/post',
		domain: 'reddit.test',
		body: 'body text',
		raw_body: 'body text',
	},)
}

function makeThingInfo (id: string, kind = 'submission',) {
	return {
		subreddit: 'testsub',
		id,
		user: 'testuser',
		title: 'Test title',
		kind,
		mod: 'testmod',
		permalink: 'https://reddit.test/item',
		postlink: 'https://reddit.test/post',
		domain: 'reddit.test',
		body: 'body text',
		raw_body: 'body text',
	}
}

/** Points the config mock at an arbitrary reason list (only the kind flags matter here). */
function setReasons (reasons: Partial<{removePosts: boolean; removeComments: boolean}>[],) {
	getConfig.mockResolvedValue({
		removalReasons: {
			pmsubject: '',
			logreason: '',
			header: '',
			footer: '',
			logsub: '',
			logtitle: '',
			reasons: reasons.map((flags,) => ({
				text: 'Rule reason',
				title: '',
				flairText: '',
				flairCSS: '',
				...flags,
			})),
		},
	},)
}

;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []

/**
 * Runs the registered `thingFlatListActions` renderer for a context and mounts whatever it returns,
 * flushing the "does any reason apply to this kind" check the pill gates itself on.
 */
async function renderFlatListActions (context: Record<string, unknown>,): Promise<HTMLElement> {
	const render = uiLocMock.renderers.get('thingFlatListActions',)
	const host = document.createElement('div',)
	document.body.appendChild(host,)
	const element = render?.({context, target: host,},) as ReactElement | null
	if (!element) { return host }
	const root = createRoot(host,)
	roots.push(root,)
	await act(async () => {
		root.render(element,)
	},)
	return host
}

/** Context for a removed thing in the flat-list slot. */
function removedThingContext (kind: 'post' | 'comment',) {
	return {
		kind,
		thingId: kind === 'comment' ? 't1_comment' : 't3_post',
		subreddit: 'testsub',
		isRemoved: true,
	}
}

function makeClick (target: Element, shiftKey = false,) {
	const event = new MouseEvent('click', {bubbles: true, cancelable: true, shiftKey,},)
	Object.defineProperty(event, 'target', {value: target,},)
	vi.spyOn(event, 'preventDefault',)
	vi.spyOn(event, 'stopPropagation',)
	vi.spyOn(event, 'stopImmediatePropagation',)
	return event
}

beforeEach(() => {
	document.body.innerHTML = ''
	document.body.style.overflow = ''
	platform.isOldReddit = true
	vi.clearAllMocks()
	uiLocMock.renderers.clear()
	showRemovalReasonsOverlay.mockImplementation((props,) => vi.fn(() => props.onClose?.()))
	setRemovalConfig()
	setThingInfo()
	removeThing.mockResolvedValue({},)
	getNativeRemovalReasons.mockResolvedValue([],)
	syncNativeReasons.mockResolvedValue({status: 'disabled',},)
	getSubredditAbout.mockResolvedValue({title: 'Toolbox-NXG', publicDescription: 'A description',},)
	getSubredditRules.mockResolvedValue([{shortName: 'Stay on topic', description: 'Support only',},],)
	// Register the thingNativeActionReplacement renderer so injectRemoveButton works.
	createRemovalReasonsHandlers(handlerSettings,)
},)

afterEach(() => {
	for (const root of roots.splice(0,)) {
		act(() => root.unmount())
	}
},)

describe('createRemovalReasonsHandlers', () => {
	it('defaults displayMode to Drawer', () => {
		expect(settingDefs.find((setting,) => setting.id === 'displayMode'),).toMatchObject({
			type: 'selector',
			default: 'Drawer',
			values: ['Drawer', 'Popup (legacy)',],
		},)
	})

	it('defaults silentRemoveDeletedUsers to disabled', () => {
		expect(settingDefs.find((setting,) => setting.id === 'silentRemoveDeletedUsers'),).toMatchObject({
			type: 'boolean',
			default: false,
		},)
	})

	it('opens the overlay for old Reddit remove clicks without confirming removal', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                    <button class="yes">yes</button>
                </span>
            </div>
        `
		const removeButton = document.querySelector('.togglebutton',)!
		const yesButton = document.querySelector<HTMLButtonElement>('.yes',)!
		const yesClick = vi.spyOn(yesButton, 'click',)
		const event = makeClick(removeButton,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(event.preventDefault,).toHaveBeenCalledOnce()
		expect(event.stopPropagation,).toHaveBeenCalledOnce()
		expect(event.stopImmediatePropagation,).toHaveBeenCalledOnce()
		expect(yesClick,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).toHaveBeenCalledWith(
			expect.objectContaining({displayMode: 'Popup (legacy)',},),
		)
		expect(document.body.style.overflow,).toBe('hidden',)
		showRemovalReasonsOverlay.mock.calls[0]![0].onClose()
		expect(document.body.style.overflow,).toBe('',)
	})

	it('hides old Reddit native remove buttons and inserts a Toolbox remove button', () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li class="remove-button">
                            <button class="togglebutton">remove</button>
                            <button class="yes">yes</button>
                        </li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!

		injectRemoveButton('t3_post', 'testsub', target,)

		expect(document.querySelector<HTMLElement>('.remove-button',)!.hidden,).toBe(true,)
		expect(document.querySelector('.toolbox-removal-reason-remove',)?.textContent,).toBe('remove',)
	})

	it('still injects Remove for an already-removed item on the modqueue (AutoMod-filtered post)', () => {
		const original = pageDetails.pageType
		pageDetails.pageType = 'queueListing'
		try {
			const render = uiLocMock.renderers.get('thingActions',)!
			const result = render({
				context: {thingId: 't3_post', subreddit: 'testsub', isRemoved: true,},
				target: document.createElement('span',),
			},)
			// A non-null render means the Remove button (its MountEffect) is injected.
			expect(result,).not.toBeNull()
		} finally {
			pageDetails.pageType = original
		}
	})

	it('does not inject Remove for an already-removed item off the modqueue (Add removal reason applies there)', () => {
		const original = pageDetails.pageType
		pageDetails.pageType = 'subredditCommentsPage'
		try {
			const render = uiLocMock.renderers.get('thingActions',)!
			const result = render({
				context: {thingId: 't3_post', subreddit: 'testsub', isRemoved: true,},
				target: document.createElement('span',),
			},)
			expect(result,).toBeNull()
		} finally {
			pageDetails.pageType = original
		}
	})

	it('hides the native remove link and inserts a Toolbox button on subreddit listing pages (no .remove-button wrapper)', () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="flat-list buttons">
                        <li><a href="#" class="togglebutton access-required" data-event-action="spam">spam</a></li>
                        <li><a href="#" class="togglebutton access-required" data-event-action="remove">remove</a></li>
                        <li><a href="#">approve</a></li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!

		injectRemoveButton('t3_post', 'testsub', target,)

		const nativeRemoveLi = document.querySelector<HTMLElement>('[data-event-action="remove"]',)!.closest('li',)!
		const toolboxSlot = document.querySelector<HTMLElement>('.toolbox-removal-reason-remove-slot',)!

		expect(nativeRemoveLi.hidden,).toBe(true,)
		expect(toolboxSlot.previousElementSibling,).toBe(nativeRemoveLi,)
		expect(document.querySelector('.toolbox-removal-reason-remove',)?.textContent,).toBe('remove',)
		// Flat-list remove sits among plain text links, so it must NOT get pretty-button styling.
		expect(document.querySelector('.toolbox-removal-reason-remove',)?.classList.contains('pretty-button',),)
			.toBe(false,)
	})

	it('hides reported-content pretty remove buttons and inserts a matching Toolbox button', () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <div class="big-mod-buttons">
                        <span>
                            <a
                                class="pretty-button access-required neutral"
                                href="#"
                                data-event-action="remove"
                                hidden=""
                            >remove</a>
                        </span>
                    </div>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!

		injectRemoveButton('t3_post', 'testsub', target,)

		const nativeRemoveButton = document.querySelector<HTMLElement>('[data-event-action="remove"]',)!
		const toolboxButton = document.querySelector<HTMLElement>('.toolbox-removal-reason-remove',)!

		expect(nativeRemoveButton.hidden,).toBe(true,)
		expect(nativeRemoveButton.style.getPropertyValue('display',),).toBe('none',)
		expect(nativeRemoveButton.style.getPropertyPriority('display',),).toBe('important',)
		expect(document.querySelector('.toolbox-removal-reason-remove-slot',)?.previousElementSibling,).toBe(
			nativeRemoveButton,
		)
		expect(toolboxButton.classList.contains('toolbox-removal-reason-remove',),).toBe(true,)
		expect(toolboxButton.textContent,).toBe('remove',)
		expect(document.querySelector('.toolbox-removal-reason-remove-item',),).toBeNull()
		// Replacing a `.big-mod-buttons` pretty-button: the Toolbox button must carry the native
		// pretty-button classes so it matches its spam/approve siblings visually.
		expect(toolboxButton.classList.contains('pretty-button',),).toBe(true,)
		expect(toolboxButton.classList.contains('neutral',),).toBe(true,)
	})

	it('replaces the old Reddit remove button instead of the spam button when both are present', () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li>
                            <form class="toggle remove-button" hidden="">
                                <input type="hidden" name="executed" value="spammed">
                                <span class="option main active">
                                    <a class="togglebutton" data-event-action="spam">spam</a>
                                </span>
                            </form>
                        </li>
                        <li>
                            <form class="toggle remove-button">
                                <input type="hidden" name="executed" value="removed">
                                <input type="hidden" name="spam" value="False">
                                <span class="option main active">
                                    <a class="togglebutton" data-event-action="remove">remove</a>
                                </span>
                            </form>
                        </li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!

		injectRemoveButton('t3_post', 'testsub', target,)

		const nativeButtons = document.querySelectorAll<HTMLElement>('.remove-button',)
		const toolboxSlot = document.querySelector<HTMLElement>('.toolbox-removal-reason-remove-slot',)!
		// The <li> containers, not the inner forms, are what get hidden/replaced
		const removeButtonLi = nativeButtons[1]!.closest('li',)!
		const spamButtonLi = nativeButtons[0]!.closest('li',)!

		expect(removeButtonLi.hidden,).toBe(true,)
		expect(spamButtonLi.hidden,).toBe(false,)
		expect(toolboxSlot.previousElementSibling,).toBe(removeButtonLi,)
		expect(spamButtonLi.nextElementSibling,).not.toBe(toolboxSlot,)
		expect(document.querySelectorAll('.toolbox-removal-reason-remove',),).toHaveLength(1,)
	})

	it('opens the overlay from the Toolbox remove button', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li class="remove-button">
                            <button class="togglebutton">remove</button>
                            <button class="yes">yes</button>
                        </li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!
		const handlers = createRemovalReasonsHandlers(handlerSettings,)
		injectRemoveButton('t3_post', 'testsub', target,)
		const yesButton = document.querySelector<HTMLButtonElement>('.yes',)!
		const yesClick = vi.spyOn(yesButton, 'click',)
		const event = makeClick(document.querySelector('.toolbox-removal-reason-remove',)!,)

		await handlers.handleClick(event,)

		expect(event.preventDefault,).toHaveBeenCalledOnce()
		expect(yesClick,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
	})

	it('marks the clicked Toolbox remove button as pending until the overlay closes', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li class="remove-button">
                            <button class="togglebutton">remove</button>
                            <button class="yes">yes</button>
                        </li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!
		const handlers = createRemovalReasonsHandlers(handlerSettings,)
		injectRemoveButton('t3_post', 'testsub', target,)
		const removeButton = document.querySelector<HTMLElement>('.toolbox-removal-reason-remove',)!

		await handlers.handleClick(makeClick(removeButton,),)

		expect(removeButton.textContent,).toBe('pending',)
		showRemovalReasonsOverlay.mock.calls[0]![0].onClose()
		expect(removeButton.textContent,).toBe('remove',)
	})

	it('opens drawer mode without locking body overflow from the stored selector value', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!,)

		await createRemovalReasonsHandlers({...handlerSettings, displayMode: 'drawer' as 'Drawer',},).handleClick(
			event,
		)

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledWith(expect.objectContaining({displayMode: 'Drawer',},),)
		expect(document.body.style.overflow,).toBe('',)
	})

	it('forwards the lock-reason-order setting to the overlay', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!,)

		await createRemovalReasonsHandlers({...handlerSettings, lockReasonOrder: true,},).handleClick(event,)

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledWith(expect.objectContaining({lockReasonOrder: true,},),)
	})

	it('opens the popup instead of the drawer while the classic look is on', async () => {
		classicTheme.enabled = true
		try {
			document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                </span>
            </div>
        `
			const event = makeClick(document.querySelector('.togglebutton',)!,)

			await createRemovalReasonsHandlers({...handlerSettings, displayMode: 'Drawer',},).handleClick(event,)

			expect(showRemovalReasonsOverlay,).toHaveBeenCalledWith(
				expect.objectContaining({displayMode: 'Popup (legacy)',},),
			)
		} finally {
			classicTheme.enabled = false
		}
	})

	it('silently removes deleted-user content when the setting is enabled', async () => {
		getApiThingInfo.mockResolvedValue({...makeThingInfo('t3_post',), user: '',},)
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!,)

		await createRemovalReasonsHandlers({
			...handlerSettings,
			silentRemoveDeletedUsers: true,
		},).handleClick(event,)

		expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('still opens Add removal reason for deleted-user content when silent removal is enabled', async () => {
		platform.isOldReddit = false
		getApiThingInfo.mockResolvedValue({...makeThingInfo('t1_comment', 'comment',), user: '',},)
		document.body.innerHTML = `
            <div class="toolbox-frontend-container" data-toolbox-type="TBcomment">
                <span
                    class="toolbox-general-button toolbox-add-removal-reason"
                    data-id="t1_comment"
                    data-subreddit="testsub"
                >Add removal reason</span>
            </div>
        `
		const event = makeClick(document.querySelector('.toolbox-add-removal-reason',)!,)

		await createRemovalReasonsHandlers({
			...handlerSettings,
			silentRemoveDeletedUsers: true,
		},).handleClick(event,)

		expect(removeThing,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
	})

	it('closes the existing drawer before opening a drawer for another item', async () => {
		getApiThingInfo
			.mockResolvedValueOnce(makeThingInfo('t3_first',),)
			.mockResolvedValueOnce(makeThingInfo('t3_second',),)
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_first" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li class="remove-button"><button class="togglebutton">remove</button></li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
            <div class="thing link" data-fullname="t3_second" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li class="remove-button"><button class="togglebutton">remove</button></li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const handlers = createRemovalReasonsHandlers({...handlerSettings, displayMode: 'drawer' as 'Drawer',},)
		document.querySelectorAll<HTMLElement>('[data-name="toolbox"]',).forEach((target, idx,) => {
			injectRemoveButton(idx === 0 ? 't3_first' : 't3_second', 'testsub', target,)
		},)
		const removeButtons = document.querySelectorAll<HTMLElement>('.toolbox-removal-reason-remove',)

		await handlers.handleClick(makeClick(removeButtons[0]!,),)
		await handlers.handleClick(makeClick(removeButtons[1]!,),)

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledTimes(2,)
		expect(showRemovalReasonsOverlay.mock.results[0]!.value,).toHaveBeenCalledOnce()
		expect(removeButtons[0]!.textContent,).toBe('remove',)
		expect(removeButtons[1]!.textContent,).toBe('pending',)
	})

	it('shift-clicks old Reddit remove buttons directly and marks the thing removed', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                    <button class="yes">yes</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!, true,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(event.preventDefault,).toHaveBeenCalled()
		expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		expect(document.querySelector('.thing',)!.classList.contains('removed',),).toBe(true,)
		expect(document.querySelector('.togglebutton',)!.textContent,).toBe('removed',)
		expect(getApiThingInfo,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('shift-clicks the old Reddit spam button as a spam removal and marks the thing spammed', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton" data-event-action="spam">spam</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!, true,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(removeThing,).toHaveBeenCalledWith('t3_post', true,)
		expect(document.querySelector('.thing',)!.classList.contains('spammed',),).toBe(true,)
		expect(document.querySelector('.togglebutton',)!.textContent,).toBe('spammed',)
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('removes as spam in one click when Better Buttons skips the remove confirmation', async () => {
		document.body.classList.add(ONE_CLICK_SPAM_CLASS,)
		try {
			document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton" data-event-action="spam">spam</button>
                </span>
            </div>
        `
			const event = makeClick(document.querySelector('.togglebutton',)!,)

			await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

			expect(event.preventDefault,).toHaveBeenCalled()
			expect(removeThing,).toHaveBeenCalledWith('t3_post', true,)
			expect(document.querySelector('.togglebutton',)!.textContent,).toBe('spammed',)
			expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
		} finally {
			document.body.classList.remove(ONE_CLICK_SPAM_CLASS,)
		}
	})

	it('still opens the overlay for a plain remove when Better Buttons skips the remove confirmation', async () => {
		document.body.classList.add(ONE_CLICK_SPAM_CLASS,)
		try {
			document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton" data-event-action="remove">remove</button>
                </span>
            </div>
        `
			const event = makeClick(document.querySelector('.togglebutton',)!,)

			await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

			expect(removeThing,).not.toHaveBeenCalled()
			expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
		} finally {
			document.body.classList.remove(ONE_CLICK_SPAM_CLASS,)
		}
	})

	it('flags the removal overlay as spam when the old Reddit spam button is clicked without shift', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton" data-event-action="spam">spam</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledWith(expect.objectContaining({spam: true,},),)
	})

	it('falls back to the page subreddit when a shift-clicked old Reddit thing has no data-subreddit', async () => {
		// Thing carries a fullname but no data-subreddit; the handler should resolve the
		// sub from the page (postSite) and still remove, rather than no-opping with a toast.
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!, true,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		expect(document.querySelector('.thing',)!.classList.contains('removed',),).toBe(true,)
	})

	it('shift-clicks the toolbox remove button directly and marks the thing removed', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <a class="toolbox-removal-reason-remove" data-id="t3_post" data-subreddit="testsub">remove</a>
            </div>
        `
		const button = document.querySelector<HTMLElement>('.toolbox-removal-reason-remove',)!
		const event = makeClick(button, true,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		expect(document.querySelector('.thing',)!.classList.contains('removed',),).toBe(true,)
		expect(button.textContent,).toBe('removed',)
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('announces a shift-click removal so other modules can react to it', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <a class="toolbox-removal-reason-remove" data-id="t3_post" data-subreddit="testsub">remove</a>
            </div>
        `
		const listener = vi.fn()
		window.addEventListener('TB_THING_REMOVED', listener,)
		const event = makeClick(document.querySelector('.toolbox-removal-reason-remove',)!, true,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)
		window.removeEventListener('TB_THING_REMOVED', listener,)

		expect(listener,).toHaveBeenCalledOnce()
		expect(listener.mock.calls[0]![0].detail,).toEqual({thingId: 't3_post', spam: false,},)
	})

	it('announces an overlay removal only once the overlay reports it removed', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton" data-event-action="spam">spam</button>
                </span>
            </div>
        `
		const listener = vi.fn()
		window.addEventListener('TB_THING_REMOVED', listener,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(
			makeClick(document.querySelector('.togglebutton',)!,),
		)
		expect(listener,).not.toHaveBeenCalled()
		showRemovalReasonsOverlay.mock.calls[0]![0].onRemoved()
		window.removeEventListener('TB_THING_REMOVED', listener,)

		expect(listener,).toHaveBeenCalledOnce()
		expect(listener.mock.calls[0]![0].detail,).toEqual({thingId: 't3_post', spam: true,},)
	})

	it.each([
		['remove', 'removed',],
		['spam', 'spammed',],
	],)('marks the thing after an overlay %s as %s', async (action, marked,) => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton" data-event-action="${action}">${action}</button>
                </span>
            </div>
        `
		await createRemovalReasonsHandlers(handlerSettings,).handleClick(
			makeClick(document.querySelector('.togglebutton',)!,),
		)
		showRemovalReasonsOverlay.mock.calls[0]![0].onRemoved()

		const {classList,} = document.querySelector('.thing',)!
		expect(['removed', 'spammed',].filter((name,) => classList.contains(name,)),).toEqual([marked,],)
	},)

	it('does not intercept clicks on buttons whose text only contains "remove" as a substring (e.g. "Removes" filter chip)', async () => {
		document.body.innerHTML = `<button type="button">Removes</button>`
		const btn = document.querySelector('button',)!
		const event = makeClick(btn,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(event.preventDefault,).not.toHaveBeenCalled()
		expect(event.stopImmediatePropagation,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('does not swallow clicks on Toolbox\'s own React buttons whose text contains "remove"', async () => {
		// The mass-moderation toolbar renders a "remove selected" button inside a React light
		// host; it drives its own onClick. The remove-button text fallback must leave it alone so
		// that handler can run, rather than preventDefault-ing the click out from under it.
		document.body.innerHTML = `
            <div class="toolbox-react-light-host">
                <button type="button">remove selected</button>
            </div>
        `
		const btn = document.querySelector('button',)!
		const event = makeClick(btn,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		expect(event.preventDefault,).not.toHaveBeenCalled()
		expect(event.stopImmediatePropagation,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('silently removes from shift-clicked Toolbox remove buttons', async () => {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li><a href="#" class="togglebutton access-required" data-event-action="remove">remove</a></li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const handlers = createRemovalReasonsHandlers(handlerSettings,)
		injectRemoveButton('t3_post', 'testsub', document.querySelector<HTMLElement>('[data-name="toolbox"]',)!,)
		const event = makeClick(document.querySelector('.toolbox-removal-reason-remove',)!, true,)

		await handlers.handleClick(event,)

		expect(event.preventDefault,).toHaveBeenCalledOnce()
		expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		expect(getApiThingInfo,).not.toHaveBeenCalled()
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('still opens the overlay from Add removal reason controls', async () => {
		platform.isOldReddit = false
		setThingInfo('comment',)
		document.body.innerHTML = `
            <div class="toolbox-frontend-container" data-toolbox-type="TBcomment">
                <span
                    class="toolbox-general-button toolbox-add-removal-reason"
                    data-id="t1_comment"
                    data-subreddit="testsub"
                >Add removal reason</span>
            </div>
        `
		const event = makeClick(document.querySelector('.toolbox-add-removal-reason',)!,)

		await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)

		// The pill carries no onClick, so this capture handler must stop the event itself —
		// otherwise the click would also reach Shreddit's full-post overlay and navigate to the post.
		expect(event.preventDefault,).toHaveBeenCalledOnce()
		expect(event.stopPropagation,).toHaveBeenCalledOnce()
		expect(event.stopImmediatePropagation,).toHaveBeenCalledOnce()
		expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
	})

	it('continues removal when no popup can be shown', async () => {
		getConfig.mockResolvedValue({removalReasons: {reasons: [],},},)
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <span class="remove-button">
                    <button class="togglebutton">remove</button>
                </span>
            </div>
        `
		const event = makeClick(document.querySelector('.togglebutton',)!,)

		await createRemovalReasonsHandlers({...handlerSettings, alwaysShow: false,},).handleClick(event,)

		expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
	})

	it('labels the Toolbox remove button "removed" when a comment is removed without a popup', async () => {
		// Comment reasons off and every reason post-only: the click removes directly, and the button
		// must show the removal rather than resetting from "pending" back to "remove".
		platform.isOldReddit = false
		getApiThingInfo.mockResolvedValue(makeThingInfo('t1_comment', 'comment',),)
		setReasons([{removePosts: true,},],)
		document.body.innerHTML = `
            <a class="toolbox-removal-reason-remove" data-id="t1_comment" data-subreddit="testsub">remove</a>
        `
		const button = document.querySelector<HTMLElement>('.toolbox-removal-reason-remove',)!

		await createRemovalReasonsHandlers({...handlerSettings, commentReasons: false,},).handleClick(
			makeClick(button,),
		)

		expect(removeThing,).toHaveBeenCalledWith('t1_comment', false,)
		expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
		expect(button.textContent,).toBe('removed',)
	})

	describe('community macro data', () => {
		/** Old Reddit remove-click on a post whose subreddit has the given reasons configured. */
		async function clickRemoveWith (reasonText: string,) {
			getConfig.mockResolvedValue({removalReasons: {reasons: [{text: reasonText, title: 'r',},],},},)
			document.body.innerHTML = `
                <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                    <span class="remove-button">
                        <button class="togglebutton">remove</button>
                    </span>
                </div>
            `
			const event = makeClick(document.querySelector('.togglebutton',)!,)
			await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)
		}

		it('fetches nothing for a reason that uses no community macros', async () => {
			// Two extra requests on every removal, to serve macros almost nobody uses, is the
			// cost this guard exists to avoid.
			await clickRemoveWith('Plain text with {author} and {subreddit}.',)

			expect(getSubredditAbout,).not.toHaveBeenCalled()
			expect(getSubredditRules,).not.toHaveBeenCalled()
		})

		it('fetches only the about data when only about macros are used', async () => {
			await clickRemoveWith('Welcome to {community_name}.',)

			expect(getSubredditAbout,).toHaveBeenCalledWith('testsub',)
			expect(getSubredditRules,).not.toHaveBeenCalled()
			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.data.communityTitle,).toBe('Toolbox-NXG',)
		})

		it('fetches only the rules when only a rule macro is used, and renders name then description', async () => {
			await clickRemoveWith('You broke {community_rule_1}.',)

			expect(getSubredditRules,).toHaveBeenCalledWith('testsub',)
			expect(getSubredditAbout,).not.toHaveBeenCalled()
			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.data.communityRules,).toEqual(['Stay on topic - Support only',],)
		})

		it('still opens the overlay when the metadata fetch fails', async () => {
			// The macros stay literal, which is no worse than not supporting them; a removal
			// must not be blocked on decorative text.
			getSubredditRules.mockRejectedValue(new Error('boom',),)

			await clickRemoveWith('You broke {community_rule_1}.',)

			expect(showRemovalReasonsOverlay,).toHaveBeenCalled()
			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.data.communityRules,).toBeUndefined()
		})
	})

	describe('buttons that only say "remove"', () => {
		/** Clicks a shreddit button with the given markup and reports whether the click was swallowed. */
		async function clickButtonIn (html: string,) {
			platform.isOldReddit = false
			document.body.innerHTML = html
			const event = makeClick(document.querySelector('button',)!,)
			await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)
			return event
		}

		it('leaves a Devvit app\'s "Remove content" button in a dialog alone', async () => {
			const event = await clickButtonIn('<dialog open><form><button>Remove content</button></form></dialog>',)

			expect(event.preventDefault,).not.toHaveBeenCalled()
			expect(event.stopImmediatePropagation,).not.toHaveBeenCalled()
			expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
		})

		it('leaves a "remove" button that is not on any post or comment alone', async () => {
			const event = await clickButtonIn('<div><button>Remove content</button></div>',)

			expect(event.preventDefault,).not.toHaveBeenCalled()
			expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
		})
	})

	describe('removal option', () => {
		/** Old Reddit remove-click on a post whose subreddit config has the given removal settings. */
		async function clickRemoveWithSettings (removalReasons: Record<string, unknown>,) {
			getConfig.mockResolvedValue({removalReasons: {reasons: [{text: 'r', title: 'r',},], ...removalReasons,},},)
			document.body.innerHTML = `
                <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                    <span class="remove-button">
                        <button class="togglebutton">remove</button>
                    </span>
                </div>
            `
			const event = makeClick(document.querySelector('.togglebutton',)!,)
			await createRemovalReasonsHandlers(handlerSettings,).handleClick(event,)
		}

		it('leaves it out when the subreddit never set one, so the mod\'s own settings apply', async () => {
			await clickRemoveWithSettings({},)

			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.data,).not.toHaveProperty('removalOption',)
		})

		it('passes a chosen option through', async () => {
			await clickRemoveWithSettings({removalOption: 'force',},)

			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.data.removalOption,).toBe('force',)
		})
	})

	describe('native reasons fallback', () => {
		/** Old Reddit remove-click on a post whose subreddit has no Toolbox reasons. */
		async function clickRemoveWithoutToolboxReasons (settings: RemovalReasonsSettings,) {
			getConfig.mockResolvedValue({removalReasons: {reasons: [],},},)
			document.body.innerHTML = `
                <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                    <span class="remove-button">
                        <button class="togglebutton">remove</button>
                    </span>
                </div>
            `
			const event = makeClick(document.querySelector('.togglebutton',)!,)
			await createRemovalReasonsHandlers(settings,).handleClick(event,)
		}

		it('opens the overlay in native mode with Reddit reasons when no Toolbox reasons exist', async () => {
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam allowed',},],)

			await clickRemoveWithoutToolboxReasons({
				...handlerSettings,
				nativeReasonsFallback: true,
				alwaysShow: false,
			},)

			expect(removeThing,).not.toHaveBeenCalled()
			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.nativeMode,).toBe(true,)
			expect(props.visibleReasons,).toHaveLength(1,)
			expect(props.visibleReasons[0],).toMatchObject({title: 'Spam', nativeReasonId: 'rr1',},)
		})

		it('keeps the subreddit message template when falling back to native reasons', async () => {
			// The sub has a header/footer/subject configured but no reasons of its own; only
			// the reason list is missing, so only the reason list should be substituted.
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam allowed',},],)
			getConfig.mockResolvedValue({
				removalReasons: {
					reasons: [],
					header: 'Hello from the mods',
					footer: 'Reply to appeal',
					pmsubject: 'Your post was removed',
					logsub: 'testsublog',
					logtitle: 'Removed: {title}',
				},
			},)
			document.body.innerHTML = `
                <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                    <span class="remove-button">
                        <button class="togglebutton">remove</button>
                    </span>
                </div>
            `
			const event = makeClick(document.querySelector('.togglebutton',)!,)
			await createRemovalReasonsHandlers({
				...handlerSettings,
				nativeReasonsFallback: true,
				alwaysShow: false,
			},).handleClick(event,)

			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.nativeMode,).toBe(true,)
			expect(props.data.header,).toBe('Hello from the mods',)
			expect(props.data.footer,).toBe('Reply to appeal',)
			expect(props.visibleReasons[0],).toMatchObject({nativeReasonId: 'rr1',},)
		})

		it('passes ampersands and angle brackets through the config fields unescaped', async () => {
			// These fields all end up in submitted content - the comment body, the Modmail
			// subject, the log post's title, a flair value - so HTML-encoding them here would
			// post a literal "&amp;". Nothing downstream consumes them as raw HTML.
			getNativeRemovalReasons.mockResolvedValue([],)
			getConfig.mockResolvedValue({
				removalReasons: {
					reasons: [{title: 'Spam & scams', text: 'no spam', flairText: 'A & B', flairCSS: 'a>b',},],
					header: 'Rules & guidelines',
					footer: '<3 the mods',
					pmsubject: 'Removed: R&D post',
					logsub: 'testsublog',
					logtitle: 'Removed & logged: {title}',
					logreason: 'spam & abuse',
				},
			},)
			document.body.innerHTML = `
                <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                    <span class="remove-button">
                        <button class="togglebutton">remove</button>
                    </span>
                </div>
            `
			const event = makeClick(document.querySelector('.togglebutton',)!,)
			await createRemovalReasonsHandlers({...handlerSettings, alwaysShow: false,},).handleClick(event,)

			const {data,} = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(data.header,).toBe('Rules & guidelines',)
			expect(data.footer,).toBe('<3 the mods',)
			expect(data.subject,).toBe('Removed: R&D post',)
			expect(data.logTitle,).toBe('Removed & logged: {title}',)
			expect(data.logReason,).toBe('spam & abuse',)
			expect(data.reasons[0],).toMatchObject({
				title: 'Spam & scams',
				flairText: 'A & B',
				flairCSS: 'a>b',
			},)
		})

		it('leaves the message template blank when the subreddit has no config at all', async () => {
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam allowed',},],)
			getConfig.mockResolvedValue(undefined,)
			document.body.innerHTML = `
                <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                    <span class="remove-button">
                        <button class="togglebutton">remove</button>
                    </span>
                </div>
            `
			const event = makeClick(document.querySelector('.togglebutton',)!,)
			await createRemovalReasonsHandlers({
				...handlerSettings,
				nativeReasonsFallback: true,
				alwaysShow: false,
			},).handleClick(event,)

			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.nativeMode,).toBe(true,)
			expect(props.data.header,).toBe('',)
			expect(props.data.footer,).toBe('',)
		})

		it('shows native reasons on a comment even when the comment-reasons setting is off (bypasses the kind filter)', async () => {
			platform.isOldReddit = false
			setThingInfo('comment',)
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam allowed',},],)
			getConfig.mockResolvedValue({removalReasons: {reasons: [],},},)
			document.body.innerHTML = `
                <div class="toolbox-frontend-container" data-toolbox-type="TBcomment">
                    <span
                        class="toolbox-general-button toolbox-add-removal-reason"
                        data-id="t1_comment"
                        data-subreddit="testsub"
                    >Add removal reason</span>
                </div>
            `
			const event = makeClick(document.querySelector('.toolbox-add-removal-reason',)!,)

			await createRemovalReasonsHandlers({
				...handlerSettings,
				nativeReasonsFallback: true,
				commentReasons: false,
			},).handleClick(event,)

			const props = showRemovalReasonsOverlay.mock.calls[0]![0]
			expect(props.nativeMode,).toBe(true,)
			expect(props.visibleReasons,).toHaveLength(1,)
		})

		it('falls back to the normal bail path when there are neither Toolbox nor native reasons', async () => {
			getNativeRemovalReasons.mockResolvedValue([],)

			await clickRemoveWithoutToolboxReasons({
				...handlerSettings,
				nativeReasonsFallback: true,
				alwaysShow: false,
			},)

			expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
			expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
		})

		it('does not fetch native reasons when the fallback setting is off', async () => {
			await clickRemoveWithoutToolboxReasons({
				...handlerSettings,
				nativeReasonsFallback: false,
				alwaysShow: false,
			},)

			expect(getNativeRemovalReasons,).not.toHaveBeenCalled()
			expect(removeThing,).toHaveBeenCalledWith('t3_post', false,)
		})
	})

	describe('Add removal reason control', () => {
		/** Finds the rendered pill, if the renderer decided to show one. */
		const pill = (host: HTMLElement,) => host.querySelector('.toolbox-add-removal-reason',)

		it('hides the control on comments when no reason applies to comments', async () => {
			setReasons([{removePosts: true,},],)
			createRemovalReasonsHandlers({...handlerSettings, commentReasons: false,},)

			expect(pill(await renderFlatListActions(removedThingContext('comment',),),),).toBeNull()
		})

		it('shows the control on comments when a reason is flagged for comments, even with the setting off', async () => {
			setReasons([{removePosts: true, removeComments: true,},],)
			createRemovalReasonsHandlers({...handlerSettings, commentReasons: false,},)

			expect(pill(await renderFlatListActions(removedThingContext('comment',),),),).toBeTruthy()
		})

		it('shows the control on comments when the comment-reasons setting is on', async () => {
			setReasons([{removePosts: true,},],)
			createRemovalReasonsHandlers({...handlerSettings, commentReasons: true,},)

			const host = await renderFlatListActions(removedThingContext('comment',),)
			expect(pill(host,)?.getAttribute('data-id',),).toBe('t1_comment',)
		})

		it('hides the control on posts when every reason is comment-only', async () => {
			setReasons([{removePosts: false, removeComments: true,},],)
			createRemovalReasonsHandlers(handlerSettings,)

			expect(pill(await renderFlatListActions(removedThingContext('post',),),),).toBeNull()
		})

		it('shows the control on posts when a reason applies to posts', async () => {
			setReasons([{removePosts: true,},],)
			createRemovalReasonsHandlers(handlerSettings,)

			expect(pill(await renderFlatListActions(removedThingContext('post',),),),).toBeTruthy()
		})

		it('shows the control when the sub has no Toolbox reasons but Reddit has native ones', async () => {
			// The pill's visibility check has to mirror what opening the overlay actually
			// resolves; missing the native fallback hides it on exactly the subs it serves.
			setReasons([],)
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam',},],)
			createRemovalReasonsHandlers({...handlerSettings, nativeReasonsFallback: true, alwaysShow: false,},)

			expect(pill(await renderFlatListActions(removedThingContext('post',),),),).toBeTruthy()
		})

		it('shows the control on comments too, since native reasons are not kind-scoped', async () => {
			setReasons([],)
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam',},],)
			createRemovalReasonsHandlers({
				...handlerSettings,
				nativeReasonsFallback: true,
				alwaysShow: false,
				commentReasons: false,
			},)

			expect(pill(await renderFlatListActions(removedThingContext('comment',),),),).toBeTruthy()
		})

		it('hides the control when the native fallback is off, even with reasons on Reddit', async () => {
			setReasons([],)
			getNativeRemovalReasons.mockResolvedValue([{id: 'rr1', title: 'Spam', message: 'No spam',},],)
			createRemovalReasonsHandlers({...handlerSettings, nativeReasonsFallback: false, alwaysShow: false,},)

			expect(pill(await renderFlatListActions(removedThingContext('post',),),),).toBeNull()
		})

		it('renders nothing for a thing that is not removed', async () => {
			setReasons([{removePosts: true,},],)
			createRemovalReasonsHandlers(handlerSettings,)

			const host = await renderFlatListActions({...removedThingContext('post',), isRemoved: false,},)
			expect(host.childElementCount,).toBe(0,)
		})

		it('reports instead of re-removing when an Add removal reason open finds no applicable reason', async () => {
			platform.isOldReddit = false
			getApiThingInfo.mockResolvedValue(makeThingInfo('t1_comment', 'comment',),)
			setReasons([{removePosts: true,},],)
			document.body.innerHTML = `
                <div class="toolbox-frontend-container" data-toolbox-type="TBcomment">
                    <span
                        class="toolbox-general-button toolbox-add-removal-reason"
                        data-id="t1_comment"
                        data-subreddit="testsub"
                    >Add removal reason</span>
                </div>
            `
			const event = makeClick(document.querySelector('.toolbox-add-removal-reason',)!,)

			await createRemovalReasonsHandlers({...handlerSettings, commentReasons: false,},).handleClick(event,)

			expect(removeThing,).not.toHaveBeenCalled()
			expect(showRemovalReasonsOverlay,).not.toHaveBeenCalled()
			expect(negativeTextFeedback,).toHaveBeenCalledOnce()
		})
	})
})

describe('native reason sync on drawer open', () => {
	/** Points the config mock at a reason list plus a nativeSync block. */
	function setSyncConfig (removalReasons: Record<string, unknown>,) {
		getConfig.mockResolvedValue({
			removalReasons: {
				pmsubject: '',
				logreason: '',
				header: '',
				footer: '',
				logsub: '',
				logtitle: '',
				reasons: [{text: 'Rule reason', title: 'A reason', flairText: '', flairCSS: '', flairTemplateID: '',},],
				...removalReasons,
			},
		},)
	}

	/** Renders a removable thing and clicks its Toolbox remove button. */
	async function openDrawer () {
		document.body.innerHTML = `
            <div class="thing link" data-fullname="t3_post" data-subreddit="testsub">
                <div class="entry">
                    <ul class="buttons">
                        <li class="remove-button">
                            <button class="togglebutton">remove</button>
                            <button class="yes">yes</button>
                        </li>
                    </ul>
                    <span data-name="toolbox"></span>
                </div>
            </div>
        `
		const target = document.querySelector<HTMLElement>('[data-name="toolbox"]',)!
		const handlers = createRemovalReasonsHandlers(handlerSettings,)
		injectRemoveButton('t3_post', 'testsub', target,)
		await handlers.handleClick(makeClick(document.querySelector('.toolbox-removal-reason-remove',)!,),)
	}

	it('schedules a sync after opening when the subreddit opts in', async () => {
		setSyncConfig({nativeSync: {enabled: true,},},)

		await openDrawer()

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
		expect(syncNativeReasons,).toHaveBeenCalledWith('testsub',)
	})

	it('does not sync when the subreddit has not opted in', async () => {
		setSyncConfig({},)

		await openDrawer()

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
		expect(syncNativeReasons,).not.toHaveBeenCalled()
	})

	it('does not sync a subreddit that takes its reasons from elsewhere', async () => {
		setSyncConfig({nativeSync: {enabled: true,}, getfrom: 'othersub',},)

		await openDrawer()

		expect(syncNativeReasons,).not.toHaveBeenCalled()
	})

	it('does not let a sync failure disturb the overlay', async () => {
		setSyncConfig({nativeSync: {enabled: true,},},)
		syncNativeReasons.mockRejectedValue(new Error('boom',),)

		await openDrawer()

		expect(showRemovalReasonsOverlay,).toHaveBeenCalledOnce()
	})
})
