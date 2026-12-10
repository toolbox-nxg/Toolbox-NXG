/** Tests for the removal submission pipeline's usernote write path. */

import {beforeEach, describe, expect, it, vi,} from 'vitest'

import type {UserNotesData,} from '../../../util/wiki/schemas/usernotes/schema'
import type {SubmitRemovalParams,} from './submitRemoval'

const postComment = vi.hoisted(() => vi.fn())
const sendModmail = vi.hoisted(() => vi.fn())
const archiveModmail = vi.hoisted(() => vi.fn())
const banUser = vi.hoisted(() => vi.fn())
const flairPost = vi.hoisted(() => vi.fn())
const postLink = vi.hoisted(() => vi.fn())
const removeThing = vi.hoisted(() => vi.fn())
const approveThing = vi.hoisted(() => vi.fn())
const distinguishThing = vi.hoisted(() => vi.fn())
const lock = vi.hoisted(() => vi.fn())
const sendOfficialRemovalMessage = vi.hoisted(() => vi.fn())
const applyNativeRemovalReason = vi.hoisted(() => vi.fn())
const updateUserNotes = vi.hoisted(() => vi.fn())
const publishSubredditNotes = vi.hoisted(() => vi.fn())
const createModNote = vi.hoisted(() => vi.fn())
const removeAllUserContent = vi.hoisted(() => vi.fn())
const getThingInfo = vi.hoisted(() => vi.fn())
const getSettingAsync = vi.hoisted(() => vi.fn())
const negativeTextFeedback = vi.hoisted(() => vi.fn())

vi.mock('webextension-polyfill', () => ({
	default: {runtime: {getURL: (path: string,) => `chrome-extension://fake/${path}`,},},
}),)

vi.mock('../../../util/persistence/settings', async (importOriginal,) => ({
	...await importOriginal<typeof import('../../../util/persistence/settings')>(),
	getSettingAsync,
}),)

vi.mock('../../../store/feedback', async (importOriginal,) => ({
	...await importOriginal<typeof import('../../../store/feedback')>(),
	negativeTextFeedback,
}),)

vi.mock('../../../api/resources/comments', () => ({postComment,}),)

vi.mock('../../../api/resources/flair', () => ({flairPost,}),)

vi.mock('../../../api/resources/removalReasons', () => ({applyNativeRemovalReason,}),)

vi.mock('../../../api/resources/modmail', () => ({archiveModmail, sendModmail,}),)

vi.mock('../../../api/resources/modnotes', () => ({createModNote,}),)

vi.mock('../../../api/resources/relationships', () => ({banUser,}),)

vi.mock('../../../api/resources/submissions', () => ({postLink,}),)

vi.mock('../../../api/resources/things', () => ({
	approveThing,
	distinguishThing,
	getThingInfo,
	lock,
	removeThing,
	sendOfficialRemovalMessage,
}),)

vi.mock('../../shared/usernotes/moduleapi', () => ({updateUserNotes,}),)

vi.mock('../../shared/usernotes/store', () => ({publishSubredditNotes,}),)

vi.mock('../../shared/proposals/gateway', () => ({removeAllUserContent,}),)

// The ModTeam reply retry pauses before resending; skip the wait.
vi.mock('../../../util/data/async', async (importOriginal,) => ({
	...await importOriginal<typeof import('../../../util/data/async')>(),
	delay: vi.fn(() => Promise.resolve()),
}),)

import {RedditApiError,} from '../../../api/parsers/redditMutation'
import type {RequestError,} from '../../../api/transport/http'
import {clearMessageLinks,} from '../../shared/usernotes/messageLinkCache'
import {submitRemoval,} from './submitRemoval'

/** A removed comment: `url` is its permalink, `link` the parent post's external URL shape. */
const commentData = {
	subreddit: 'testsub',
	fullname: 't1_comment',
	id: 'comment',
	author: 'testuser',
	title: '',
	kind: 'comment',
	mod: 'testmod',
	url: 'https://www.reddit.com/r/testsub/comments/post/-/comment/',
	// Comments have no `url` field on the API thing, so postlink/link is empty.
	link: '',
	domain: '',
	body: '> body',
	raw_body: 'body',
	uri_body: 'body',
	uri_title: '',
	subject: 'Removal',
	logReason: '',
	header: '',
	footer: '',
	logSub: '',
	logTitle: '',
	reasons: [],
}

/** Pipeline params for a comment removal leaving a usernote with "include link" checked. */
function makeParams (overrides: Partial<SubmitRemovalParams> = {},): SubmitRemovalParams {
	return {
		data: commentData,
		reasonText: 'You broke rule 1.',
		flairText: '',
		flairCSS: '',
		flairTemplateID: '',
		subject: 'Removal',
		baseLogTitle: '',
		logReasonText: '',
		tokenSource: {},
		reasonType: 'reply',
		reasonSticky: false,
		reasonAsSub: false,
		reasonAutoArchive: false,
		reasonCommentAsSubreddit: false,
		actionLockThread: false,
		actionLockComment: false,
		leaveUsernote: true,
		noteDestination: 'toolbox',
		usernoteText: 'rule 1',
		usernoteType: undefined,
		usernoteIncludeLink: true,
		usernoteIncludeMessage: true,
		subredditColors: [],
		issueBan: false,
		banPermanent: false,
		banDays: 0,
		banNote: '',
		...overrides,
	}
}

/** Returns the single note saved for the removed user, failing the test when absent. */
function savedNote () {
	expect(updateUserNotes,).toHaveBeenCalledOnce()
	// The merged dataset is republished on a successful write; read the note back from there.
	expect(publishSubredditNotes,).toHaveBeenCalledOnce()
	const {notes,} = publishSubredditNotes.mock.calls[0]![1] as {notes: UserNotesData}
	const note = notes.users[commentData.author]?.notes[0]
	expect(note,).toBeDefined()
	return note!
}

beforeEach(() => {
	vi.clearAllMocks()
	clearMessageLinks()
	removeThing.mockResolvedValue({},)
	// Debug and developer mode off unless a test turns one on.
	getSettingAsync.mockResolvedValue(false,)
	applyNativeRemovalReason.mockResolvedValue(undefined,)
	createModNote.mockResolvedValue({},)
	postComment.mockResolvedValue({fullname: 't1_reply',},)
	distinguishThing.mockResolvedValue({},)
	sendModmail.mockResolvedValue({conversation: {id: 'convo123', isInternal: false,},},)
	// No existing usernotes page; the pipeline starts from a fresh skeleton. The
	// mock runs the caller's real transform against that skeleton and returns the
	// merged dataset, mirroring the queued read-merge-write in the module API.
	updateUserNotes.mockImplementation(
		async (_subreddit: string, transform: (n: UserNotesData,) => string | undefined,) => {
			const fresh: UserNotesData = {ver: 6, users: {},}
			const reason = transform(fresh,)
			return reason === undefined ? undefined : fresh
		},
	)
},)

describe('submitRemoval usernote write', () => {
	it('links the removed comment\'s own permalink when the reason is sent as a comment reply', async () => {
		const result = await submitRemoval(makeParams(), () => {},)

		expect(result,).toEqual({ok: true,},)
		// Comment removals link the comment's own permalink (`data.url`);
		// `data.link` is empty for comments, so the note must not use it.
		expect(savedNote(),).toMatchObject({note: 'rule 1', link: commentData.url,},)
		expect(savedNote().messageLink,).toBeUndefined()
	})

	it('links the removed item and the modmail conversation when the reason is sent as modmail', async () => {
		const result = await submitRemoval(makeParams({reasonType: 'pm', reasonAsSub: true,},), () => {},)

		expect(result,).toEqual({ok: true,},)
		expect(savedNote(),).toMatchObject({
			link: commentData.url,
			messageLink: 'https://www.reddit.com/mail/perma/convo123',
		},)
	})

	it('omits the link when "include link" is unchecked', async () => {
		const result = await submitRemoval(makeParams({usernoteIncludeLink: false,},), () => {},)

		expect(result,).toEqual({ok: true,},)
		expect(savedNote().link,).toBeUndefined()
	})

	it('writes no Reddit mod note for the Toolbox destination', async () => {
		const result = await submitRemoval(makeParams(), () => {},)

		expect(result,).toEqual({ok: true,},)
		expect(createModNote,).not.toHaveBeenCalled()
	})
})

describe('submitRemoval native mod note write', () => {
	it('writes the note to Reddit and not the wiki, attached to the removed thing', async () => {
		const result = await submitRemoval(
			makeParams({noteDestination: 'native', nativeNoteLabel: 'SPAM_WATCH',},),
			() => {},
		)

		expect(result,).toEqual({ok: true,},)
		expect(createModNote,).toHaveBeenCalledWith({
			subreddit: 'testsub',
			user: 'testuser',
			note: 'rule 1',
			redditID: 't1_comment',
			label: 'SPAM_WATCH',
		},)
		// The two destinations are either/or: nothing reaches the usernotes wiki.
		expect(updateUserNotes,).not.toHaveBeenCalled()
		expect(publishSubredditNotes,).not.toHaveBeenCalled()
	})

	it('omits the label when no Reddit label was resolved', async () => {
		await submitRemoval(makeParams({noteDestination: 'native',},), () => {},)

		expect(createModNote,).toHaveBeenCalledWith(
			expect.not.objectContaining({label: expect.anything(),},),
		)
	})

	it('leaves no note at all when the note text is blank', async () => {
		const result = await submitRemoval(makeParams({noteDestination: 'native', usernoteText: '  ',},), () => {},)

		expect(result,).toEqual({ok: true,},)
		expect(createModNote,).not.toHaveBeenCalled()
	})

	it('truncates a note past Reddit\'s length limit instead of failing the removal', async () => {
		const result = await submitRemoval(
			makeParams({noteDestination: 'native', usernoteText: 'x'.repeat(400,),},),
			() => {},
		)

		expect(result,).toEqual({ok: true,},)
		expect(createModNote,).toHaveBeenCalledWith(expect.objectContaining({note: 'x'.repeat(250,),},),)
	})

	it('fails the removal when Reddit rejects the note', async () => {
		createModNote.mockRejectedValueOnce(new Error('reddit rejected',),)

		const result = await submitRemoval(makeParams({noteDestination: 'native',},), () => {},)

		expect(result,).toEqual({ok: false, error: 'failed to save Reddit mod note',},)
	})
})

describe('submitRemoval native removal-reason registration', () => {
	it('registers each native reason after removal while still delivering the message', async () => {
		const result = await submitRemoval(
			makeParams({leaveUsernote: false, nativeReasonIds: ['r1', 'r2',],},),
			() => {},
		)

		expect(result,).toEqual({ok: true,},)
		expect(applyNativeRemovalReason.mock.calls,).toEqual([
			[{itemId: 't1_comment', reasonId: 'r1',},],
			[{itemId: 't1_comment', reasonId: 'r2',},],
		],)
		// Registration must happen after the removal (Reddit requires an already-removed item).
		expect(removeThing.mock.invocationCallOrder[0]!,).toBeLessThan(
			applyNativeRemovalReason.mock.invocationCallOrder[0]!,
		)
		// The user message is still delivered via the normal reply pipeline.
		expect(postComment,).toHaveBeenCalledOnce()
	})

	it('warns but does not abort when a registration call fails', async () => {
		applyNativeRemovalReason.mockRejectedValueOnce(new Error('reddit rejected',),)
		const onWarning = vi.fn()

		const result = await submitRemoval(
			makeParams({leaveUsernote: false, nativeReasonIds: ['r1',],},),
			onWarning,
		)

		expect(result,).toEqual({ok: true,},)
		expect(onWarning,).toHaveBeenCalledWith('failed to register native removal reason',)
	})

	it('never calls the native API for a standard Toolbox removal', async () => {
		const result = await submitRemoval(makeParams({leaveUsernote: false,},), () => {},)

		expect(result,).toEqual({ok: true,},)
		expect(applyNativeRemovalReason,).not.toHaveBeenCalled()
	})
})

describe('submitRemoval ban with remove-all', () => {
	const banParams = (overrides: Partial<SubmitRemovalParams> = {},) =>
		makeParams({leaveUsernote: false, issueBan: true, banPermanent: true, banRemoveAll: true, ...overrides,},)

	it('notes the removal in the ban message and clears the user content after banning', async () => {
		removeAllUserContent.mockResolvedValue('done',)

		const result = await submitRemoval(banParams(), () => {},)

		expect(result.ok,).toBe(true,)
		const {banMessage,} = banUser.mock.calls[0]![0] as {banMessage: string}
		expect(banMessage,).toContain('All of your posts and comments in this subreddit have been removed',)
		expect(removeAllUserContent,).toHaveBeenCalledWith('testsub', 'testuser',)
		expect(banUser.mock.invocationCallOrder[0],).toBeLessThan(removeAllUserContent.mock.invocationCallOrder[0]!,)
	})

	it('leaves the notice off the ban message when told to stay quiet, but still clears the content', async () => {
		removeAllUserContent.mockResolvedValue('done',)

		const result = await submitRemoval(banParams({banRemoveAllSilent: true,},), () => {},)

		expect(result.ok,).toBe(true,)
		const {banMessage,} = banUser.mock.calls[0]![0] as {banMessage: string}
		expect(banMessage,).not.toContain('have been removed',)
		expect(removeAllUserContent,).toHaveBeenCalledWith('testsub', 'testuser',)
	})

	it('reports an error when remove-all is refused', async () => {
		removeAllUserContent.mockResolvedValue('refused',)

		const result = await submitRemoval(banParams(), () => {},)

		expect(result.ok,).toBe(false,)
		expect(banUser,).toHaveBeenCalledOnce()
	})

	it('ignores remove-all on a temporary ban', async () => {
		await submitRemoval(banParams({banPermanent: false, banDays: 3,},), () => {},)

		expect(removeAllUserContent,).not.toHaveBeenCalled()
		const {banMessage,} = banUser.mock.calls[0]![0] as {banMessage: string}
		expect(banMessage,).not.toContain('have been removed',)
	})
})

describe('submitRemoval reply as the subreddit', () => {
	const asSubreddit = (overrides: Partial<SubmitRemovalParams> = {},) =>
		makeParams({reasonCommentAsSubreddit: true, leaveUsernote: false, ...overrides,},)

	/** A non-2xx rejection as the transport raises it, carrying Reddit's JSON body. */
	const httpRefusal = (status: number, body: unknown,): RequestError => {
		const error: RequestError = new Error('Response returned non-2xx status code',)
		error.response = new Response(JSON.stringify(body,), {status,},)
		return error
	}

	it('locks the thread only after the ModTeam reply is sent', async () => {
		sendOfficialRemovalMessage.mockResolvedValue(undefined,)

		const result = await submitRemoval(asSubreddit({actionLockThread: true,},), () => {},)

		expect(result.ok,).toBe(true,)
		expect(lock,).toHaveBeenCalledWith('t1_comment',)
		expect(sendOfficialRemovalMessage.mock.invocationCallOrder[0]!,).toBeLessThan(
			lock.mock.invocationCallOrder[0]!,
		)
	})

	it('retries when Reddit refuses the reply, then succeeds', async () => {
		sendOfficialRemovalMessage
			.mockRejectedValueOnce(httpRefusal(400, {message: 'Cannot do this as testsub-ModTeam',},),)
			.mockResolvedValueOnce(undefined,)

		const result = await submitRemoval(asSubreddit(), () => {},)

		expect(result.ok,).toBe(true,)
		expect(sendOfficialRemovalMessage,).toHaveBeenCalledTimes(2,)
	})

	it('keeps retrying while Reddit does not yet see the item as removed', async () => {
		const invalidId = () =>
			httpRefusal(400, {
				explanation: 'The specified id is invalid',
				message: 'Bad Request',
				reason: 'INVALID_ID',
			},)
		sendOfficialRemovalMessage
			.mockRejectedValueOnce(invalidId(),)
			.mockRejectedValueOnce(invalidId(),)
			.mockResolvedValueOnce(undefined,)

		const result = await submitRemoval(asSubreddit(), () => {},)

		expect(result.ok,).toBe(true,)
		expect(sendOfficialRemovalMessage,).toHaveBeenCalledTimes(3,)
	})

	it('reports Reddit\'s own reason when every retry is refused, and still locks', async () => {
		sendOfficialRemovalMessage.mockRejectedValue(
			new RedditApiError([['FORBIDDEN', 'Cannot do this as testsub-ModTeam',],],),
		)

		const result = await submitRemoval(asSubreddit({actionLockThread: true,},), () => {},)

		expect(sendOfficialRemovalMessage,).toHaveBeenCalledTimes(4,)
		expect(lock,).toHaveBeenCalledWith('t1_comment',)
		expect(result,).toEqual({
			ok: false,
			error: 'error: failed to post reply as ModTeam account (Cannot do this as testsub-ModTeam)',
		},)
	})

	it('does not resend after a network failure, since the reply may have posted', async () => {
		sendOfficialRemovalMessage.mockRejectedValue(new Error('Failed to fetch',),)

		const result = await submitRemoval(asSubreddit(), () => {},)

		expect(sendOfficialRemovalMessage,).toHaveBeenCalledOnce()
		expect(result.ok,).toBe(false,)
	})

	it('reports both failures when the reply and the lock fail', async () => {
		sendOfficialRemovalMessage.mockRejectedValue(new Error('Failed to fetch',),)
		lock.mockRejectedValueOnce(new Error('nope',),)

		const result = await submitRemoval(asSubreddit({actionLockThread: true,},), () => {},)

		expect(result,).toEqual({
			ok: false,
			error: 'errors: failed to post reply as ModTeam account (Failed to fetch); failed to lock post',
		},)
	})
})

describe('submitRemoval removal read-back', () => {
	/** Turns on the named Utils setting only. */
	const enable = (name: 'debugMode' | 'devMode',) =>
		getSettingAsync.mockImplementation((_module: string, setting: string,) => Promise.resolve(setting === name,))
	/** A `/api/info` answer for the removed comment. */
	const infoWith = (data: Record<string, unknown>,) => ({data: {children: [{kind: 't1', data,},], after: null,},})

	it('does not read the item back outside debug and developer mode', async () => {
		await submitRemoval(makeParams(), () => {},)
		await new Promise((resolve,) => setTimeout(resolve, 0,))

		expect(getThingInfo,).not.toHaveBeenCalled()
	})

	it('warns in debug mode when Reddit has not applied the removal', async () => {
		enable('debugMode',)
		getThingInfo.mockResolvedValue(infoWith({removed: false, spam: false, banned_by: null,},),)

		const result = await submitRemoval(makeParams(), () => {},)

		expect(result.ok,).toBe(true,)
		await vi.waitFor(() => expect(negativeTextFeedback,).toHaveBeenCalledOnce())
		expect(getThingInfo,).toHaveBeenCalledWith('testsub', 't1_comment',)
	})

	it('stays quiet in developer mode when the removal is applied', async () => {
		enable('devMode',)
		getThingInfo.mockResolvedValue(infoWith({removed: true, banned_by: 'testmod',},),)

		await submitRemoval(makeParams(), () => {},)

		await vi.waitFor(() => expect(getThingInfo,).toHaveBeenCalledOnce())
		await new Promise((resolve,) => setTimeout(resolve, 0,))
		expect(negativeTextFeedback,).not.toHaveBeenCalled()
	})
})
