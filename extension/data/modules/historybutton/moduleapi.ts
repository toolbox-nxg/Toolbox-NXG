/** API helpers for fetching and aggregating a user's submission and comment history data. */
import type {CommentData, RedditThing, SubmissionData,} from '../../api/resources/things'
import {aboutUser,} from '../../api/resources/users'
import {getUserComments, getUserSubmissions,} from '../../api/resources/users'
import {accountFromOembed, accountFromUrl, countLinkedAccount, type OembedData, type ResolvedAccount,} from './accounts'
import {type CommentHistoryData, type LinkedAccounts, type SubmissionHistoryData, type UserInfo,} from './schema'

/**
 * Fetches basic account information for a Reddit user.
 * @returns Account age, submission karma, and comment karma.
 */
export async function getUserInfo (user: string,): Promise<UserInfo> {
	const {data,} = await aboutUser(user,)
	return {
		createdAt: new Date(data.created_utc * 1000,),
		submissionKarma: data.link_karma,
		commentKarma: data.comment_karma,
	}
}

// Matches http(s) URLs; excludes trailing punctuation that isn't part of the URL.
const urlRegex = /https?:\/\/[^\s"()[\]<>]+/g
// Sentence punctuation that commonly follows a URL in prose ("see https://x.com/foo.").
// Underscore is deliberately absent: handles can end with one.
const trailingPunctuation = /[.,;:!?'*~]+$/

/** Returns the non-Reddit URLs linked in `text`. */
function extractExternalLinks (text: string,): URL[] {
	const matches = text.match(urlRegex,) ?? []
	const result: URL[] = []
	for (const raw of matches) {
		try {
			const url = new URL(raw.replace(trailingPunctuation, '',),)
			if (url.hostname && url.hostname !== 'reddit.com' && !url.hostname.endsWith('.reddit.com',)) {
				result.push(url,)
			}
		} catch {
			// malformed URL, skip
		}
	}
	return result
}

function incrementDomain (map: Record<string, {count: number}>, domain: string,) {
	const entry = map[domain] ??= {count: 0,}
	entry.count++
}

/**
 * Counts the external link domains and recognized accounts in `text` into `domains` and `accounts`.
 * No-ops if `text` is falsy.
 */
function accumulateTextLinks (
	domains: Record<string, {count: number}>,
	accounts: LinkedAccounts,
	text: string | null | undefined,
) {
	if (!text) { return }
	for (const url of extractExternalLinks(text,)) {
		incrementDomain(domains, url.hostname,)
		const account = accountFromUrl(url.href,)
		if (account) {
			countLinkedAccount(accounts, account,)
		}
	}
}

/** Submission fields read when aggregating history; `media`/`secure_media` carry Reddit's oEmbed data. */
type HistorySubmission = SubmissionData & {
	selftext?: string
	removed_by_category?: string | null
	media?: {oembed?: OembedData} | null
	secure_media?: {oembed?: OembedData} | null
}

// removed_by_category values that mean the user took the post down themselves.
const selfRemovedCategories = new Set(['author', 'deleted',],)

/**
 * Whether a submission was removed by someone other than its author: moderators, AutoModerator,
 * Reddit's spam filters, or Reddit itself. Reddit includes `removed_by_category` in a user's
 * post history even for subreddits the viewer doesn't moderate, unlike removed comments,
 * which drop out of the history entirely (so there's no comment equivalent).
 */
export function isRemovedByOthers (category: string | null | undefined,): boolean {
	return !!category && !selfRemovedCategories.has(category,)
}

/** Resolves the account behind a link submission: oEmbed author first, then the link URL itself. */
function submissionAccount (submission: HistorySubmission,): ResolvedAccount | undefined {
	const oembed = submission.media?.oembed ?? submission.secure_media?.oembed
	return (oembed && accountFromOembed(oembed,)) || (submission.url ? accountFromUrl(submission.url,) : undefined)
}

/** Adds one page of submissions to the running totals in `data`. */
function addSubmissions (data: SubmissionHistoryData, children: RedditThing<HistorySubmission>[],) {
	data.total += children.length
	for (const {data: submission,} of children) {
		const domainEntry = data.domains[submission.domain ?? ''] ??= {count: 0,}
		domainEntry.count += 1

		const subredditEntry = data.subreddits[submission.subreddit] ??= {count: 0, karma: 0, removed: 0,}
		subredditEntry.count += 1
		subredditEntry.karma += submission.score ?? 0
		if (isRemovedByOthers(submission.removed_by_category,)) {
			subredditEntry.removed += 1
			data.removed += 1
		}

		if (submission.is_self) {
			accumulateTextLinks(data.textLinkDomains, data.textLinkAccounts, submission.selftext,)
		} else {
			const account = submissionAccount(submission,)
			if (account) {
				countLinkedAccount(data.accounts, account,)
			}
		}
	}
}

/**
 * Fetches and aggregates a user's submission history into domain, subreddit, and linked-account frequency tables.
 * @param user The user whose submission history to fetch.
 * @param onProgress Called after each page with a snapshot of the totals so far. Snapshots are
 *   independent copies, so they can go straight into React state.
 * @returns Total and removed submission counts, per-domain counts, per-subreddit counts with karma and
 * removals, accounts submitted from, and external domains and accounts linked in selfpost bodies.
 */
export async function getSubmissionHistoryData (
	user: string,
	onProgress?: (data: SubmissionHistoryData,) => void,
): Promise<SubmissionHistoryData> {
	const data: SubmissionHistoryData = {
		total: 0,
		domains: Object.create(null,) as SubmissionHistoryData['domains'],
		subreddits: Object.create(null,) as SubmissionHistoryData['subreddits'],
		removed: 0,
		textLinkDomains: Object.create(null,) as SubmissionHistoryData['textLinkDomains'],
		accounts: Object.create(null,) as LinkedAccounts,
		textLinkAccounts: Object.create(null,) as LinkedAccounts,
	}
	await getUserSubmissions(user, (items,) => {
		addSubmissions(data, items as RedditThing<HistorySubmission>[],)
		onProgress?.(snapshot(data,),)
	},)
	return data
}

/** Adds one page of comments by `userLower` to the running totals in `data`. */
function addComments (
	data: CommentHistoryData,
	children: RedditThing<CommentData & {body?: string}>[],
	userLower: string,
) {
	data.total += children.length
	for (const comment of children) {
		const {subreddit, body, link_author: linkAuthor,} = comment.data
		data.subreddits[subreddit] ??= 0
		data.subreddits[subreddit] += 1
		accumulateTextLinks(data.linkDomains, data.linkAccounts, body,)
		if (linkAuthor?.toLowerCase() === userLower) {
			data.opCount++
		} else if (linkAuthor === '[deleted]') {
			data.deletedPostCount++
		}
	}
}

/**
 * Fetches and aggregates a user's comment history into subreddit and external link domain frequency tables.
 * @param user The user whose comment history to fetch.
 * @param commentCount Maximum number of comments to retrieve.
 * @param onProgress Called after each page with an independent snapshot of the totals so far.
 * @returns Total comment count, per-subreddit counts, external domains linked in comment bodies, and
 *   how many comments were made as OP or on since-deleted posts.
 */
export async function getCommentHistoryData (
	user: string,
	commentCount: number,
	onProgress?: (data: CommentHistoryData,) => void,
): Promise<CommentHistoryData> {
	const data: CommentHistoryData = {
		total: 0,
		subreddits: Object.create(null,) as CommentHistoryData['subreddits'],
		linkDomains: Object.create(null,) as CommentHistoryData['linkDomains'],
		linkAccounts: Object.create(null,) as LinkedAccounts,
		opCount: 0,
		deletedPostCount: 0,
	}
	const userLower = user.toLowerCase()
	await getUserComments(user, commentCount, (items,) => {
		addComments(data, items as RedditThing<CommentData & {body?: string}>[], userLower,)
		onProgress?.(snapshot(data,),)
	},)
	return data
}

/**
 * Deep-copies running totals so a progress report can't be changed by later pages. Copies keep
 * null-prototype records, so subreddit names like `constructor` stay safe keys.
 */
function snapshot<T extends object,> (value: T,): T {
	const copy = Object.create(Object.getPrototypeOf(value,),) as Record<string, unknown>
	for (const [key, entry,] of Object.entries(value,)) {
		copy[key] = entry !== null && typeof entry === 'object' ? snapshot(entry,) : entry
	}
	return copy as T
}
