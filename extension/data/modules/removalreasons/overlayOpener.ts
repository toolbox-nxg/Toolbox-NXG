/**
 * Cross-module entry point for opening the removal-reasons overlay. The overlay opener is a
 * closure inside {@link createRemovalReasonsHandlers} (it captures the module's settings + open-
 * overlay registry), so it is registered here at init and other modules call {@link
 * openRemovalReasonOverlay} instead of reaching into removalreasons internals. Mirrors the
 * provider-injection pattern used by the proposals gateway (`setCurrentUserProvider`).
 */

/**
 * Body class Better Buttons sets while its "Remove remove/approve confirmation" setting is on. The
 * removal-reasons click handler checks it synchronously (it must decide before `preventDefault`) and
 * lets old Reddit's native spam button remove as spam in one click instead of opening the overlay,
 * matching the legacy toolbox.
 */
export const ONE_CLICK_SPAM_CLASS = 'toolbox-one-click-spam'

/** Options accepted by the removal-reasons overlay opener. */
export interface OpenRemovalOverlayOptions {
	/** Fullname of the thing to remove (`t3_...`/`t1_...`). */
	thingID: string
	/** Subreddit the thing belongs to (no `r/` prefix). */
	thingSubreddit: string
	/** Whether the thing is a comment (vs a post). */
	isComment: boolean
	/** Remove as spam (trains the spam filter) rather than a plain removal. */
	spam?: boolean
}

type Opener = (options: OpenRemovalOverlayOptions,) => void

let opener: Opener | null = null

/**
 * Registers the live overlay opener (called once when the removalreasons handlers initialize) and
 * cleared on teardown. Injectable so tests and other modules need not import the handlers factory.
 * @param fn The opener, or `null` to unregister.
 */
export function setRemovalOverlayOpener (fn: Opener | null,): void {
	opener = fn
}

/**
 * Whether the removalreasons module is active (its opener is registered), so a caller can fall
 * back to acting directly when it isn't.
 * @returns `true` while removal reasons is active.
 */
export function isRemovalOverlayActive (): boolean {
	return opener !== null
}

/**
 * Opens the removal-reasons overlay for a thing. Does nothing when the removalreasons module is
 * not active (no opener registered); the return value tells callers so they can act directly.
 * @param options Which thing to remove, and whether to remove it as spam.
 * @returns `true` if the overlay was opened, `false` when removal reasons isn't active.
 */
export function openRemovalReasonOverlay (options: OpenRemovalOverlayOptions,): boolean {
	if (!opener) { return false }
	opener(options,)
	return true
}
