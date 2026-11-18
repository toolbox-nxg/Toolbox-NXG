/**
 * Inline moderator-action buttons rendered into a Shreddit thing's flat-list row
 * (`toolbox-flat-list-slot`). Surfaces the mod actions that otherwise live in Reddit's lazy ⋯
 * overflow menu - Remove as Spam, Lock/Unlock, Distinguish (comments) plus Sticky/Unsticky on the
 * viewer's own top-level comments, and Sticky/Unsticky and Mark/Unmark NSFW (posts) - so a moderator
 * can act without opening the menu. Every action routes
 * through the proposals gateway, so training-mode capture and the second-opinion flow apply
 * uniformly (UI must never call the moderation API primitives directly). The per-item recent-actions
 * history is surfaced separately by the Queue Tools module (its `thingDetails` table), on both
 * platforms.
 *
 * Renders the inline set: Spam and the Toolbox Remove link (shown until the item is removed), then
 * Approve (always shown, so a reported-but-not-removed item can be approved too), then Lock and the
 * post/comment-specific toggles. Reddit's own inline mod actions are hidden by CSS, so these stand in
 * for them. That hide is gated on the `toolbox-mod-actions-present` marker this component adds to its
 * host thing once mod status resolves (see toolbox-buttons.css), so a thing whose Toolbox row never
 * renders keeps its native controls. The Remove link carries the `toolbox-removal-reason-remove`
 * class so the removalreasons document-level handler drives its click; this component only emits the
 * markup (it already depends on removalreasons for the Spam -> removal-overlay path).
 */

import {useEffect, useState,} from 'react'

import {getCurrentUser,} from '../../../api/resources/me'
import {FlatListAction,} from '../../../shared/controls/FlatListAction'
import {useAncestorClass,} from '../../../shared/controls/useAncestorClass'
import {useIsMod,} from '../../../shared/controls/useIsMod'
import {positiveTextFeedback,} from '../../../store/feedback'
import createLogger from '../../../util/infra/logging'
import {classes,} from '../../../util/ui/reactMount'
import {isRemovalOverlayActive, openRemovalReasonOverlay,} from '../../removalreasons/overlayOpener'
import {
	type ProposalContext,
	proposeOrApprove,
	proposeOrDistinguish,
	proposeOrLock,
	proposeOrMarkNsfw,
	type ProposeOrPerformResult,
	proposeOrRemove,
	proposeOrSticky,
	proposeOrUnlock,
	proposeOrUnsticky,
} from '../../shared/proposals/gateway'

const log = createLogger('ModActions',)

/** Props for the inline mod-action row. */
export interface FlatListModActionsProps {
	/** Subreddit the thing belongs to (no `r/` prefix). */
	subreddit: string
	/** Fullname of the post/comment (`t3_...`/`t1_...`). */
	itemId: string
	/** Whether the thing is a post or a comment (drives which actions show). */
	itemKind: 'post' | 'comment'
	/** Whether the thing is already removed (hides the Spam button). */
	isRemoved: boolean
	/** Initial NSFW state, read from the post's `nsfw` attribute (posts only). */
	initialNsfw?: boolean | undefined
	/** Initial locked state, read best-effort from the thing's `locked` attribute. */
	initialLocked?: boolean | undefined
	/** Initial stickied state, read best-effort from the post's `stickied`/`pinned` attribute (posts only). */
	initialStickied?: boolean | undefined
	/** Relative permalink for the item, recorded on captured proposals for display. */
	link?: string | undefined
	/** Comment author (comments only); Distinguish is only offered on the viewer's own comments. */
	author?: string | undefined
	/**
	 * Whether a comment is top-level (`depth="0"`). Only top-level comments can be
	 * distinguish-and-stickied, so the Sticky action is offered only when this is true.
	 * Comment-only; ignored for posts.
	 */
	isTopLevelComment?: boolean
	/**
	 * The host `shreddit-post`/`shreddit-comment` element. Marked with `toolbox-mod-actions-present`
	 * once mod status resolves so the native-control-hiding CSS applies only where these Toolbox mod
	 * buttons actually render (see toolbox-buttons.css). Null when the ancestor couldn't be resolved.
	 */
	host?: Element | null
}

/** Visual/interaction state of a single action button. */
type ButtonState = 'idle' | 'pending' | 'done' | 'error'

/** Props for one action button. */
interface ModActionButtonProps {
	/** Label shown in the idle state (already reflects any toggle direction). */
	label: string
	/** Accessible tooltip describing the action. */
	title: string
	/**
	 * Performs the action via the gateway. `'handed-off'` means another surface (the removal
	 * overlay) took over, so the button just returns to idle.
	 */
	run: () => Promise<ProposeOrPerformResult | 'handed-off'>
	/** Feedback shown when the action was captured for review instead of performed. */
	capturedMessage: string
	/** Called after a real (`'performed'`) action - lets the parent flip toggle state. */
	onPerformed?: () => void
	/** Terminal label shown after a successful one-shot perform (e.g. "spammed"); omit for toggles. */
	performedLabel?: string
	/** Extra class names for the link (e.g. a marker a document-level handler looks for). */
	className?: string
	/** `data-*` attributes for the link, read by document-level handlers. */
	dataAttributes?: Record<`data-${string}`, string>
}

/**
 * A single mod-action button, rendered as a link styled like Reddit's native pills. Runs its
 * gateway action on click and reflects pending/error feedback. Always stops the click from reaching
 * Shreddit's full-post overlay link so the action fires instead of navigating to the post.
 */
function ModActionButton (
	{label, title, run, capturedMessage, onPerformed, performedLabel, className, dataAttributes,}: ModActionButtonProps,
) {
	const [state, setState,] = useState<ButtonState>('idle',)

	/** Runs the action, mapping the gateway outcome to button feedback. */
	async function onClick () {
		if (state === 'pending') { return }
		setState('pending',)
		try {
			const result = await run()
			if (result === 'handed-off') {
				setState('idle',)
			} else if (result === 'captured') {
				// Captured for review - nothing changed on Reddit, so keep the original label.
				positiveTextFeedback(capturedMessage,)
				setState('idle',)
			} else {
				onPerformed?.()
				setState(performedLabel ? 'done' : 'idle',)
			}
		} catch (error) {
			log.error(`mod action "${label}" failed:`, error,)
			setState('error',)
			setTimeout(() => setState('idle',), 2000,)
		}
	}

	const text = state === 'done' && performedLabel
		? performedLabel
		: state === 'error'
		? `${label} failed`
		: label

	return (
		<FlatListAction
			{...dataAttributes}
			className={classes(
				className,
				state === 'pending' && 'is-pending',
				state === 'error' && 'is-error',
			)}
			title={title}
			onClick={() => void onClick()}
		>
			{text}
		</FlatListAction>
	)
}

/** Renders the inline mod-action buttons for a Shreddit post/comment when the viewer is a mod. */
export function FlatListModActions (
	{
		subreddit,
		itemId,
		itemKind,
		isRemoved,
		initialNsfw,
		initialLocked,
		initialStickied,
		link,
		author,
		isTopLevelComment = false,
		host,
	}: FlatListModActionsProps,
) {
	// Only moderators of the sub may act; `null` until the cached check resolves.
	const isMod = useIsMod(subreddit,)
	// Mark the host thing so the native-control-hiding CSS (toolbox-buttons.css) applies only once
	// these Toolbox mod buttons are confirmed to render. Runs before the `isMod` early return below so
	// the hook order stays stable; the class is added only when `isMod === true` and removed on unmount
	// or if mod status flips - a comment/post whose replacement never mounts keeps its native controls.
	useAncestorClass(host ?? null, 'toolbox-mod-actions-present', isMod === true,)
	// Logged-in username, used to limit Distinguish to the viewer's own comments (Reddit only allows
	// distinguishing your own). `null` until resolved.
	const [currentUser, setCurrentUser,] = useState<string | null>(null,)
	// Toggle directions seeded best-effort from the thing's DOM attributes (read in dom.tsx) so the
	// first click goes the right way, then flipped locally after a real action. When Shreddit doesn't
	// expose a readable attribute the seed falls back to the primary verb (Lock/Sticky), and a wrong
	// first click there self-corrects on the next render.
	const [locked, setLocked,] = useState(initialLocked ?? false,)
	const [stickied, setStickied,] = useState(initialStickied ?? false,)
	const [nsfw, setNsfw,] = useState(initialNsfw ?? false,)
	// Local removed-state, seeded from the location context (a snapshot captured once at injection and
	// never refreshed). The row's own Approve flips it back to not-removed so Spam/Remove reappear
	// without a page reload. The reverse (Spam/Remove -> removed) isn't reflected here: those route
	// through the removal overlay, which can be cancelled and reports completion across the
	// document-handler boundary - the overlay is the feedback there.
	const [removed, setRemoved,] = useState(isRemoved,)

	// Resolve the logged-in username so Distinguish can be limited to the viewer's own comments.
	// Only needed for comments; posts never show Distinguish.
	useEffect(() => {
		if (itemKind !== 'comment') { return }
		let cancelled = false
		void getCurrentUser().then((value,) => {
			if (!cancelled) { setCurrentUser(value,) }
		},).catch(() => {
			if (!cancelled) { setCurrentUser(null,) }
		},)
		return () => {
			cancelled = true
		}
	}, [itemKind,],)

	if (isMod !== true) { return null }

	const isPost = itemKind === 'post'
	// Distinguish only applies to the viewer's own comments (Reddit disallows distinguishing others').
	const isOwnComment = !isPost && currentUser !== null && !!author
		&& author.toLowerCase() === currentUser.toLowerCase()
	const ctx: ProposalContext = {subreddit, itemId, itemKind, ...(link ? {link,} : {}),}

	return (
		<>
			{!removed && (
				// Opens the removal overlay flagged as spam. With the Removal Reasons module off there is
				// no overlay, so it removes as spam directly instead of doing nothing.
				<ModActionButton
					label="Spam"
					title="Remove as spam"
					performedLabel="spammed"
					capturedMessage="Spam removal sent for review"
					run={() =>
						openRemovalReasonOverlay({
								thingID: itemId,
								thingSubreddit: subreddit,
								isComment: itemKind === 'comment',
								spam: true,
							},)
							? Promise.resolve('handed-off' as const,)
							: proposeOrRemove(ctx, true,)}
				/>
			)}
			{!removed && (
				// Toolbox Remove, rendered here so it sits right after Spam (the two removal actions
				// grouped, Spam first). It carries `toolbox-removal-reason-remove` so the removalreasons
				// document-level capture handler routes the click to the removal overlay - the same
				// markup contract removalreasons relies on. That handler stops the click in the capture
				// phase, so this button's own `run` only fires when removal reasons is off, and then
				// removes directly (no reasons) instead of doing nothing.
				<ModActionButton
					label="Remove"
					title="Remove this item"
					performedLabel="removed"
					capturedMessage="Removal sent for review"
					className="toolbox-removal-reason-remove"
					dataAttributes={{'data-id': itemId, 'data-subreddit': subreddit,}}
					run={() =>
						isRemovalOverlayActive()
							? Promise.resolve('handed-off' as const,)
							: proposeOrRemove(ctx, false,)}
				/>
			)}
			{
				/*
				Approve is always shown on posts and comments, regardless of removed state: a moderator
				may want to approve a reported-but-not-removed item (clearing its reports) just as often
				as an already-removed one, so gating it on `removed` hid it exactly where the modqueue
				needs it. Routed through the gateway like the rest. The native approve is hidden on every
				Toolbox row by CSS (the `mod-action-button` rule and the `shreddit-mod-inline-actions`
				host hide), so this Toolbox one never duplicates it. See toolbox-buttons.css. On a real
				approve, flip `removed` so a removed row swaps Spam/Remove back in (no terminal label: the
				swap is the feedback); a captured trainee approve leaves the row unchanged.
			*/
			}
			<ModActionButton
				label="Approve"
				title={isPost ? 'Approve this post' : 'Approve this comment'}
				capturedMessage="Approve sent for review"
				onPerformed={() => setRemoved(false,)}
				run={() => proposeOrApprove(ctx,)}
			/>
			<ModActionButton
				label={locked ? 'Unlock' : 'Lock'}
				title={locked ? 'Unlock this thread' : 'Lock this thread'}
				capturedMessage="Lock change sent for review"
				onPerformed={() => setLocked((v,) => !v)}
				run={() => locked ? proposeOrUnlock(ctx,) : proposeOrLock(ctx,)}
			/>
			{isOwnComment && (
				<ModActionButton
					label="Distinguish"
					title="Distinguish as moderator"
					performedLabel="distinguished"
					capturedMessage="Distinguish sent for review"
					run={() => proposeOrDistinguish(ctx, false,)}
				/>
			)}
			{isOwnComment && isTopLevelComment && (
				// Stickying a comment IS distinguish-with-sticky in Reddit's API, so this one action both
				// distinguishes and pins. Unstickying re-distinguishes with `sticky: false`, which drops the
				// pin while leaving the comment distinguished. Reddit only allows this on top-level comments.
				<ModActionButton
					label={stickied ? 'Unsticky' : 'Sticky'}
					title={stickied ? 'Unsticky this comment' : 'Distinguish and sticky this comment'}
					capturedMessage="Sticky change sent for review"
					onPerformed={() => setStickied((v,) => !v)}
					run={() => proposeOrDistinguish(ctx, !stickied,)}
				/>
			)}
			{isPost && (
				<ModActionButton
					label={stickied ? 'Unsticky' : 'Sticky'}
					title={stickied ? 'Unsticky this post' : 'Sticky this post'}
					capturedMessage="Sticky change sent for review"
					onPerformed={() => setStickied((v,) => !v)}
					run={() => stickied ? proposeOrUnsticky(ctx,) : proposeOrSticky(ctx, undefined,)}
				/>
			)}
			{isPost && (
				<ModActionButton
					label={nsfw ? 'Unmark NSFW' : 'Mark NSFW'}
					title={nsfw ? 'Remove the NSFW mark' : 'Mark as NSFW'}
					capturedMessage="NSFW change sent for review"
					onPerformed={() => setNsfw((v,) => !v)}
					run={() => proposeOrMarkNsfw(ctx, !nsfw,)}
				/>
			)}
		</>
	)
}
