/** Tests for the Shreddit provider layer. */

import {afterEach, beforeEach, describe, expect, it, vi,} from 'vitest'

const provideLocation = vi.hoisted(() => vi.fn(() => () => {}))
vi.mock('../../dom/uiLocations', () => ({provideLocation,}),)

import {createShredditHandlers,} from './dom'

const settings = {feedPageUsernames: false, pinnedPostUsernames: false,}

/** Contexts provided to `authorActions` on `container`, in call order. */
function authorActionsCalls (container: Element,) {
	return provideLocation.mock.calls
		.filter(([location, target,],) => location === 'authorActions' && target === container)
		.map(([, , context,],) => context as {author: string; thingId: string})
}

beforeEach(() => {
	provideLocation.mockClear()
},)

afterEach(() => {
	document.body.innerHTML = ''
},)

describe('mod-notes-opener author slots', () => {
	it('re-provides the slot when Reddit updates the opener to name another user', () => {
		document.body.innerHTML = `
			<mod-notes-opener user-name="alice" subreddit-name="testsub"
				thing-id="t1_one" post-id="t3_abc"></mod-notes-opener>`
		const handlers = createShredditHandlers(settings,)
		handlers.handleListenerLoaded()

		const opener = document.querySelector('mod-notes-opener',)!
		const container = opener.nextElementSibling!
		expect(container.classList.contains('toolbox-author-slot',),).toBe(true,)
		expect(authorActionsCalls(container,).at(-1,),).toMatchObject({author: 'alice', thingId: 't1_one',},)

		opener.setAttribute('user-name', 'bob',)
		opener.setAttribute('thing-id', 't1_two',)
		handlers.handleOpenerAttributeMutations(
			[{type: 'attributes', target: opener, attributeName: 'user-name',} as unknown as MutationRecord,],
			{} as MutationObserver,
		)

		expect(authorActionsCalls(container,).at(-1,),).toMatchObject({author: 'bob', thingId: 't1_two',},)
		// No second slot is made for the same opener.
		expect(document.querySelectorAll('.toolbox-author-slot',).length,).toBe(1,)
	})

	it('ignores opener changes before the listener has loaded', () => {
		document.body.innerHTML = `
			<mod-notes-opener user-name="alice" subreddit-name="testsub"></mod-notes-opener>
			<span class="toolbox-author-slot"></span>`
		const handlers = createShredditHandlers(settings,)
		handlers.handleOpenerAttributeMutations(
			[{type: 'attributes', target: document.querySelector('mod-notes-opener',),} as unknown as MutationRecord,],
			{} as MutationObserver,
		)
		expect(provideLocation,).not.toHaveBeenCalled()
	})
})
