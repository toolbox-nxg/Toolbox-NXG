/**
 * The removal submission pipeline: removes the thing, then handles flair, log
 * post, reply/Modmail delivery, usernote, and ban according to the chosen
 * options. Pure async logic - all UI feedback flows back through the returned
 * result and the `onWarning` callback.
 *
 * The usernote write path and outgoing message bodies are wire-format
 * sensitive; their construction must not change shape.
 */

import {describeRedditError, isRedditRefusal,} from '../../../api/parsers/redditMutation'
import {postComment,} from '../../../api/resources/comments'
import {flairPost,} from '../../../api/resources/flair'
import {archiveModmail, sendModmail,} from '../../../api/resources/modmail'
import {createModNote,} from '../../../api/resources/modnotes'
import {banUser,} from '../../../api/resources/relationships'
import {applyNativeRemovalReason,} from '../../../api/resources/removalReasons'
import {postLink,} from '../../../api/resources/submissions'
import {
	approveThing,
	distinguishThing,
	getThingInfo,
	lock,
	removeThing,
	sendOfficialRemovalMessage,
} from '../../../api/resources/things'
import {removalReasons, utils,} from '../../../framework/moduleIds'
import {negativeTextFeedback,} from '../../../store/feedback'
import {delay,} from '../../../util/data/async'
import {removeQuotes,} from '../../../util/data/string'
import createLogger from '../../../util/infra/logging'
import {getSettingAsync,} from '../../../util/persistence/settings'
import type {RemovalTarget,} from '../../../util/wiki/schemas/proposals/schema'
import {type UserNoteColor,} from '../../../util/wiki/schemas/usernotes/schema'
import {removeAllBanNotice,} from '../../shared/banMacros/schema'
import {maxNativeNoteLength,} from '../../shared/modnotes/schema'
import {removeAllUserContent,} from '../../shared/proposals/gateway'
import {rememberMessageLink,} from '../../shared/usernotes/messageLinkCache'
import {updateUserNotes,} from '../../shared/usernotes/moduleapi'
import {applyUserNoteMutation, makeUserNoteEntry,} from '../../shared/usernotes/noteMutations'
import {publishSubredditNotes,} from '../../shared/usernotes/store'
import {
	banError,
	distinguishError,
	flairError,
	lockCommentError,
	lockPostError,
	logPostError,
	logReasonMissingError,
	modmailArchiveError,
	modmailError,
	nativeNoteError,
	nativeReasonError,
	noReasonError,
	noReplyTypeError,
	type ReasonType,
	removeAllError,
	removeError,
	replyError,
	replyErrorSubreddit,
	usernoteError,
} from '../components/RemovalReasonsOverlay.helpers'
import type {NoteDestination,} from '../schema'

const log = createLogger(removalReasons,)

/**
 * Pauses before each retry of a ModTeam reply Reddit refused right after the removal. Reddit can
 * take several seconds to see the item as removed, so the waits grow; about ten seconds in all.
 */
export const officialReplyRetryDelaysMs = [1500, 3000, 5000,] as const

/** Wait before reading a removal back, so normal propagation isn't reported as a failure. */
export const removalReadBackDelayMs = 3000

/**
 * Debug/developer-mode diagnostic: reads the item back after a removal and says so when Reddit
 * accepted the removal but has not applied it. Reddit has answered `/api/remove` with success
 * while holding the removal for many minutes, which leaves the item up and makes the ModTeam
 * reply fail with INVALID_ID. Reports only; never changes the removal flow.
 * @param subreddit Subreddit the item is in.
 * @param fullname Fullname of the removed item.
 */
async function checkRemovalApplied (subreddit: string, fullname: string,): Promise<void> {
	// Runs detached from the removal, so nothing here may reject - including the settings read.
	try {
		const [debugMode, devMode,] = await Promise.all([
			getSettingAsync(utils, 'debugMode', false,),
			getSettingAsync(utils, 'devMode', false,),
		],)
		if (!debugMode && !devMode) { return }
		await delay(removalReadBackDelayMs,)
		const thing = (await getThingInfo(subreddit, fullname,)).data.children[0]
		if (!thing) {
			log.warn(`removal read-back: ${fullname} not found`,)
			return
		}
		const {removed, spam, banned_by: bannedBy,} = thing.data
		if (removed === true || spam === true) { return }
		log.warn(`removal read-back: Reddit has not applied the removal of ${fullname}`, {
			removed,
			spam,
			bannedBy,
		},)
		negativeTextFeedback(`Reddit accepted the removal of ${fullname} but has not applied it yet`,)
	} catch (error) {
		log.warn(`removal read-back of ${fullname} failed:`, await describeRequestError(error,),)
	}
}

/**
 * Renders a failed API call as status plus response body, for log lines that are the only
 * record of a best-effort call. A rejected request throws an `Error` carrying the full
 * `Response`; without reading it the message is just "non-2xx status code", which cannot
 * tell a rejected argument from a missing permission.
 * @param error The thrown value.
 */
async function describeRequestError (error: unknown,): Promise<string> {
	const response = (error as {response?: Response}).response
	if (!(response instanceof Response)) { return String(error,) }
	// Clone before reading: the caller may still want the untouched body.
	const body = await response.clone().text().catch(() => '')
	return `HTTP ${response.status}${body ? ` ${body.slice(0, 500,)}` : ''}`
}

/** Everything the submission pipeline needs, captured from the overlay's form state. */
export interface SubmitRemovalParams {
	/**
	 * The removed thing's metadata. Narrowed to {@link RemovalTarget} (the 9 fields
	 * the pipeline actually reads) so the params double as the serializable frozen
	 * intent for a removal-reason proposal. The overlay passes the full
	 * `RemovalReasonsData`, which is structurally assignable.
	 */
	data: RemovalTarget
	/** Final composed reason text, with header/footer and tokens already applied. */
	reasonText: string
	/**
	 * Display title(s) of the selected reason template(s), joined with ", ". Carried only
	 * so {@link freezeRemovalParams} can record it on a proposal for review; the removal
	 * pipeline itself does not read it.
	 */
	reasonTitle?: string
	/** Trimmed flair text accumulated from the selected reasons; empty = no flair. */
	flairText: string
	/** Trimmed flair CSS class accumulated from the selected reasons; empty = no flair. */
	flairCSS: string
	flairTemplateID: string
	/** Token-substituted Modmail subject line. */
	subject: string
	/** Token-substituted log post title (before `{reason}` substitution). */
	baseLogTitle: string
	/** User-entered public log reason, substituted into `{reason}` in the log title. */
	logReasonText: string
	reasonType: ReasonType
	reasonSticky: boolean
	reasonAsSub: boolean
	reasonAutoArchive: boolean
	reasonCommentAsSubreddit: boolean
	actionLockThread: boolean
	actionLockComment: boolean
	/** Remove as spam (trains the spam filter) rather than a plain removal. */
	spam?: boolean
	leaveUsernote: boolean
	/**
	 * Where the note goes: the Toolbox wiki or Reddit's own mod notes. Strictly
	 * either/or - a removal writes one note, never both.
	 */
	noteDestination: NoteDestination
	usernoteText: string
	usernoteType: string | undefined
	/**
	 * Reddit label type (e.g. `'BAN'`) for a `native` note; unlabelled when absent.
	 * Ignored for the `toolbox` destination, which uses `usernoteType` instead.
	 */
	nativeNoteLabel?: string
	usernoteIncludeLink: boolean
	/** Store the removal modmail conversation link on the usernote. */
	usernoteIncludeMessage: boolean
	subredditColors: UserNoteColor[] | null
	issueBan: boolean
	banPermanent: boolean
	banDays: number
	banNote: string
	/** With a permanent ban, also remove all the user's posts and comments in the subreddit. */
	banRemoveAll?: boolean
	/** With `banRemoveAll`, leave the "your posts and comments were removed" notice off the ban message. */
	banRemoveAllSilent?: boolean
	/**
	 * Reddit native removal-reason ids to register in the mod log after the item is
	 * removed. Present only in native-reasons fallback mode; empty/absent for Toolbox
	 * reasons, keeping the standard path a no-op.
	 */
	nativeReasonIds?: string[]
}

/** Outcome of the submission pipeline. */
export type SubmitRemovalResult =
	| {ok: true}
	| {
		ok: false
		error: string
		/** Form area to highlight for this error, when one applies. */
		errorField?: 'buttons' | 'logReasonInput'
	}

/**
 * Runs the full removal pipeline for the composed reason.
 * @param params Form state captured at submit time.
 * @param onWarning Reports a non-fatal problem (e.g. flair or distinguish
 *   failure) that should be surfaced without aborting the removal.
 */
export async function submitRemoval (
	params: SubmitRemovalParams,
	onWarning: (message: string,) => void,
): Promise<SubmitRemovalResult> {
	const {
		data,
		reasonText,
		flairText: ft,
		flairCSS: fc,
		flairTemplateID,
		subject,
		baseLogTitle,
		logReasonText,
		reasonType,
		reasonSticky,
		reasonAsSub,
		reasonAutoArchive,
		reasonCommentAsSubreddit,
		actionLockThread,
		actionLockComment,
		leaveUsernote,
		noteDestination,
		usernoteText,
		usernoteType,
		nativeNoteLabel,
		usernoteIncludeLink,
		usernoteIncludeMessage,
		subredditColors,
		issueBan,
		banPermanent,
		banDays,
		banNote,
	} = params
	// Remove-all rides on a permanent ban only, matching the mod button.
	const removeAll = issueBan && banPermanent && params.banRemoveAll === true
	const banNotice = removeAll && params.banRemoveAllSilent !== true ? removeAllBanNotice : ''

	try {
		await removeThing(data.fullname, params.spam ?? false,)
	} catch {
		return {ok: false, error: removeError,}
	}
	void checkRemovalApplied(data.subreddit, data.fullname,)

	// Native-reasons fallback: register the selected Reddit reason(s) in the mod log now that
	// the item is removed. This only records the reason - the user message is still delivered
	// by the normal pipeline below. Reddit stores one reason per item, so on a multi-select the
	// last call wins; all selected messages are still delivered as the combined body.
	// Best-effort, like flair: a failure warns but must not abort an otherwise-successful removal.
	if (params.nativeReasonIds?.length) {
		for (const reasonId of params.nativeReasonIds) {
			try {
				await applyNativeRemovalReason({itemId: data.fullname, reasonId,},)
			} catch (error) {
				// This path only ever logs, so the log has to carry enough to act on. Reddit's
				// status and body separate a rejected reason id from a permissions problem;
				// "non-2xx status code" on its own separates nothing.
				log.error(
					`failed to register native removal reason ${reasonId}: ${await describeRequestError(error,)}`,
					error,
				)
				onWarning(nativeReasonError,)
			}
		}
	}

	/**
	 * Full URL of the modmail conversation carrying the removal reason, set
	 * once the modmail delivery succeeds. The usernote write in `runExtras`
	 * runs after delivery settles, so this is populated in time to be stored
	 * on the note as its `messageLink`.
	 */
	let removalMessageLink = ''

	// Flair if needed
	if ((ft !== '' || fc !== '') && data.kind !== 'comment') {
		flairPost({
			postLink: data.fullname,
			subreddit: data.subreddit,
			text: ft,
			cssClass: fc,
			templateID: flairTemplateID,
		},).catch(() => {
			onWarning(flairError,)
		},)
	}

	/** Post-delivery extras: usernote write and ban, both fatal on failure. */
	const runExtras = async () => {
		if (!data.author) { return }

		// Bans suppress the regular removal modmail (the ban message carries the
		// reason), and reasons too long for the native ban message are delivered
		// through a dedicated modmail conversation instead. Send that modmail
		// *before* the usernote write below so the note can carry its link -
		// it's the only removal message that exists when banning.
		let banMsg = reasonText
		if (issueBan && reasonText.length + banNotice.length > 999) {
			let conversationUrl = ''
			try {
				const mailBody = `${reasonText}\n\n---\n[[Link to removed ${data.kind}](${data.url})]`
				const res = await sendModmail({
					subreddit: data.subreddit,
					to: data.author,
					subject,
					body: mailBody,
					isAuthorHidden: true,
				},)
				conversationUrl = `https://www.reddit.com/message/messages/${res.conversation.id}`
				removalMessageLink = `https://www.reddit.com/mail/perma/${res.conversation.id}`
				// Let notes added later this page session link to this conversation.
				rememberMessageLink([data.url,], removalMessageLink,)
			} catch {
				// Modmail send failed - fall back to generic text with no link.
			}
			banMsg = conversationUrl
				? `See [here](${conversationUrl}) for more information about this ban.`
				: 'See your modmail inbox for more information about this ban.'
		}

		if (leaveUsernote && usernoteText.trim()) {
			if (noteDestination === 'native') {
				try {
					await createModNote({
						subreddit: data.subreddit,
						user: data.author,
						// Reddit rejects a note over its length limit outright, and the
						// auto-composed text (every selected reason's `default_note`, joined)
						// can easily run past it. Truncate like the ban note below rather
						// than fail a removal that has already happened.
						note: usernoteText.trim().slice(0, maxNativeNoteLength,),
						// Attaches the note to the item that prompted it, the way the usernotes
						// popup does with its context id. There is no "include link" choice
						// here: the attachment *is* how a native note references the thing.
						redditID: data.fullname,
						...(nativeNoteLabel !== undefined ? {label: nativeNoteLabel,} : {}),
					},)
					// Unlike the Toolbox note below, this cannot carry `data.mod`: Reddit
					// authors a mod note as the calling account, with no way to attribute it
					// to someone else. On a proposal replay the note therefore lands under
					// the reviewer's name rather than the trainee who proposed it.
				} catch {
					throw new Error(nativeNoteError,)
				}
			} else {
				try {
					const newNote = makeUserNoteEntry({
						note: usernoteText,
						mod: data.mod,
						// Link the removed thing's own permalink (`url`). `link` is the
						// submission link: empty for comments and the external URL for
						// link posts, so neither matches "link to removed item".
						...(usernoteIncludeLink && data.url ? {link: data.url,} : {}),
						...(usernoteType !== undefined ? {type: usernoteType,} : {}),
						...(usernoteIncludeMessage && removalMessageLink ? {messageLink: removalMessageLink,} : {}),
					},)
					// Merge the new note into the live dataset inside the save queue so
					// a note added concurrently by another mod isn't clobbered.
					const merged = await updateUserNotes(
						data.subreddit,
						(fresh,) => applyUserNoteMutation(fresh, data.author, {change: 'add', note: newNote,},),
					)
					if (merged) {
						publishSubredditNotes(data.subreddit, {notes: merged, colors: subredditColors ?? [],},)
					}
				} catch {
					throw new Error(usernoteError,)
				}
			}
		}

		if (issueBan) {
			try {
				await banUser({
					user: data.author,
					subreddit: data.subreddit,
					note: banNote.slice(0, 300,),
					banMessage: banMsg + banNotice,
					banDuration: banPermanent ? 0 : banDays,
					banContext: data.link,
				},)
			} catch {
				throw new Error(banError,)
			}
		}

		if (removeAll) {
			// After the ban, so the user can't post more in the meantime. Refused in training mode
			// (a bulk action is never captured), which surfaces as this error like a failed scan.
			let outcome: 'done' | 'refused'
			try {
				outcome = await removeAllUserContent(data.subreddit, data.author,)
			} catch (error) {
				log.error('remove-all after ban failed', error,)
				outcome = 'refused'
			}
			if (outcome === 'refused') { throw new Error(removeAllError,) }
		}
	}

	const sendNativeRemovalMessage = async (logLink: string | null,): Promise<SubmitRemovalResult> => {
		if (reasonText.trim().length < 1) {
			if ((ft !== '' || fc !== '') && data.kind !== 'comment') {
				return {ok: true,}
			}
			return {ok: false, error: noReasonError,}
		}

		if (logLink == null && reasonType === 'none') {
			return {ok: false, error: noReplyTypeError, errorField: 'buttons',}
		}

		const msg = logLink !== null ? reasonText.replace('{loglink}', logLink,) : reasonText

		const notifyByModmail = !issueBan && (reasonType === 'pm' || reasonType === 'both')
		const notifyByReply = reasonType === 'reply' || reasonType === 'both'

		// Reddit refuses the ModTeam reply until it sees the item as removed, which can lag the
		// removal by seconds: it answers "Cannot do this as <sub>-ModTeam" or INVALID_ID ("The
		// specified id is invalid"). A refusal writes nothing, so it is retried after growing
		// pauses; a network failure is not, since that reply may have been posted anyway.
		const sendReplyAsSubreddit = async () => {
			const send = () =>
				sendOfficialRemovalMessage({
					fullname: data.fullname,
					message: msg,
					lockComment: actionLockComment,
				},)
			try {
				for (let attempt = 0;; attempt++) {
					try {
						await send()
						break
					} catch (error) {
						const pause = officialReplyRetryDelaysMs[attempt]
						if (pause === undefined || !isRedditRefusal(error,)) { throw error }
						log.warn(
							`ModTeam reply to ${data.fullname} refused; retrying:`,
							await describeRedditError(error,),
						)
						await delay(pause,)
					}
				}
			} catch (error) {
				const detail = await describeRedditError(error,)
				log.error(`ModTeam reply to ${data.fullname} failed:`, detail, error,)
				throw new Error(`${replyErrorSubreddit} (${detail})`,)
			}
		}

		const sendReplyAsSelf = async () => {
			let comment
			try {
				comment = await postComment(data.fullname, msg,)
			} catch {
				throw new Error(replyError,)
			}
			try {
				await distinguishThing(comment.fullname, reasonSticky,)
			} catch {
				onWarning(distinguishError,)
			}
			if (actionLockComment) {
				try {
					await lock(comment.fullname,)
				} catch {
					throw new Error(lockCommentError,)
				}
			}
		}

		const sendModmailMessage = async () => {
			const body = `${msg}\n\n---\n[[Link to your ${data.kind}](${data.url})]`
			let res: Awaited<ReturnType<typeof sendModmail>>
			try {
				res = await sendModmail({
					subreddit: data.subreddit,
					to: data.author,
					subject,
					body,
					// Hide the sending mod's identity only when the reason is sent "as
					// the subreddit"; otherwise it goes out as the individual mod.
					isAuthorHidden: reasonAsSub,
				},)
			} catch {
				throw new Error(modmailError,)
			}
			const id = res.conversation.id
			// Record the conversation so the usernote written below (and any
			// note added later this page session) can carry the message link.
			// Keyed by the thing's own permalink only: `data.link` is the
			// submission's *target* URL, which for link posts points at an
			// arbitrary page - possibly an unrelated reddit thread - and would
			// poison the cache for notes added on that thread.
			removalMessageLink = `https://www.reddit.com/mail/perma/${id}`
			rememberMessageLink([data.url,], removalMessageLink,)
			const isInternal = res.conversation.isInternal
			if (reasonAutoArchive && !isInternal) {
				try {
					await archiveModmail(id,)
				} catch {
					throw new Error(modmailArchiveError,)
				}
			}
		}

		const results = await Promise.allSettled([
			notifyByReply
				? (reasonCommentAsSubreddit ? sendReplyAsSubreddit() : sendReplyAsSelf())
				: Promise.resolve(),
			notifyByModmail ? sendModmailMessage() : Promise.resolve(),
		],)
		const errors = results
			.filter((r,) => r.status === 'rejected')
			.map((r,) => (r.reason instanceof Error ? r.reason.message : String(r.reason,)))
		// Lock the thread only after the reply is sent: Reddit can refuse the ModTeam reply on
		// a thread it already sees as locked. Locks even when the reply failed, as asked.
		if (actionLockThread) {
			try {
				await lock(data.fullname,)
			} catch (err) {
				log.error(`error locking ${data.fullname}:`, err,)
				errors.push(lockPostError,)
			}
		}
		if (errors.length) {
			return {ok: false, error: `error${errors.length > 1 ? 's' : ''}: ${errors.join('; ',)}`,}
		}
		try {
			await runExtras()
			return {ok: true,}
		} catch (err) {
			return {ok: false, error: err instanceof Error ? err.message : String(err,),}
		}
	}

	if (data.logSub) {
		let logTitleMut = baseLogTitle
		if (logTitleMut.indexOf('{reason}',) >= 0) {
			if (!logReasonText) {
				return {ok: false, error: logReasonMissingError, errorField: 'logReasonInput',}
			}
			logTitleMut = logTitleMut.replace('{reason}', logReasonText,)
		}
		let post
		try {
			post = await postLink(
				data.logSub,
				data.url || data.link,
				removeQuotes(logTitleMut,),
			)
		} catch {
			return {ok: false, error: logPostError,}
		}
		// Best-effort: approve the freshly-posted log entry so it doesn't sit in the
		// modqueue. A failure here must not abort the removal, so log and continue.
		try {
			await approveThing(post.name,)
		} catch (err) {
			log.error('Failed to approve removal log post:', err,)
		}
		if (reasonType === 'none') {
			try {
				await runExtras()
				return {ok: true,}
			} catch (err) {
				return {ok: false, error: err instanceof Error ? err.message : String(err,),}
			}
		}
		return sendNativeRemovalMessage(post.url,)
	}
	return sendNativeRemovalMessage(null,)
}
