/** DOM finders for mod-notes-opener elements outside of feed credit bars. */

import {isThingRemoved,} from './things'

/** Data extracted from a mod-notes-opener element outside feed credit bars. */
export interface ModNotesTarget {
	opener: Element
	author: string
	subreddit: string
	thingId: string
	postId: string
	conversationId: string | null
	/**
	 * The ancestor shreddit-comment, shreddit-post, or mod-queue-list-item that still needs a
	 * thing-level container, or null when none was found or one already exists.
	 */
	thingAncestor: Element | null
	/** Whether the thing has been removed. */
	isRemoved: boolean
}

/** Fullname of a shreddit-comment (`thingid`) or shreddit-post (`id`), or `''` when it has none. */
function ancestorFullname (ancestor: Element | null,): string {
	if (!ancestor) { return '' }
	const id = ancestor.getAttribute('thingid',) || ancestor.getAttribute('id',) || ''
	return /^t[13]_/.test(id,) ? id : ''
}

/**
 * Find mod-notes-opener elements that need a toolbox author anchor.
 * Skips openers inside feed credit bars (handled by findCreditBarTargets), hover card
 * slots, avatar slots, and those already processed (marked with a .toolbox-author-slot
 * next sibling).
 *
 * Note: mod-queue-list-item is included in ancestor lookups for forward compatibility,
 * but current Reddit queues render shreddit-post/shreddit-comment with view-context="ModQueue".
 */
export function findModNotesTargets (root: Element,): ModNotesTarget[] {
	const results: ModNotesTarget[] = []
	for (const opener of root.querySelectorAll('mod-notes-opener',)) {
		if (opener.closest('[id^="feed-post-credit-bar-"]',)) { continue }
		if (opener.closest('[slot="content"]',)) { continue }
		if (opener.closest('[slot="commentAvatar"]',)) { continue }
		if (getOpenerAuthorSlot(opener,)) { continue }

		const fields = readModNotesOpener(opener,)
		if (!fields) { continue }

		const ancestor = getOpenerThing(opener,)
		const thingAncestor = ancestor && !ancestor.querySelector(':scope > .toolbox-thing-slot',)
			? ancestor
			: null
		const removed = ancestor ? isThingRemoved(ancestor,) : false

		results.push({opener, ...fields, thingAncestor, isRemoved: removed,},)
	}
	return results
}

/** The shreddit-comment, shreddit-post or mod-queue-list-item a mod-notes-opener belongs to. */
function getOpenerThing (opener: Element,): Element | null {
	return opener.closest('shreddit-comment',)
		?? opener.closest('shreddit-post',)
		?? opener.closest('mod-queue-list-item',)
}

/** The user and item a mod-notes-opener currently names. */
export type ModNotesOpenerFields = Pick<
	ModNotesTarget,
	'author' | 'subreddit' | 'thingId' | 'postId' | 'conversationId'
>

/**
 * Reads the user and item a mod-notes-opener names, from its attributes as they are now.
 * Returns `null` when it names no user or subreddit.
 */
export function readModNotesOpener (opener: Element,): ModNotesOpenerFields | null {
	const author = opener.getAttribute('user-name',)
	const subreddit = opener.getAttribute('subreddit-name',)
	if (!author || !subreddit) { return null }
	// The opener normally carries the fullname, but fall back to the enclosing comment or
	// post so a native note written from here is still attached to the item.
	const thingId = opener.getAttribute('thing-id',) || ancestorFullname(getOpenerThing(opener,),)
	const postId = opener.getAttribute('post-id',) ?? ''
	const conversationId = opener.getAttribute('conversation-id',)
	return {author, subreddit, thingId, postId, conversationId,}
}

/** Attributes whose change means a mod-notes-opener now names a different user or item. */
export const modNotesOpenerIdentityAttributes = ['user-name', 'subreddit-name', 'thing-id', 'post-id',]

/**
 * Returns the Toolbox author slot placed directly after a mod-notes-opener, or `null` when the
 * opener hasn't been given one.
 */
export function getOpenerAuthorSlot (opener: Element,): Element | null {
	const next = opener.nextElementSibling
	return next?.classList.contains('toolbox-author-slot',) ? next : null
}
