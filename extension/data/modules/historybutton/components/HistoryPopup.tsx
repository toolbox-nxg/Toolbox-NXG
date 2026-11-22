/** Draggable popup that displays a user's submission and comment history broken down by domain, subreddit, and linked account. */
import {useState,} from 'react'
import {Provider,} from 'react-redux'

import {historyButton,} from '../../../framework/moduleIds'
import {GeneralButton,} from '../../../shared/controls/GeneralButton'
import {Window,} from '../../../shared/window/Window'
import store from '../../../store/index'
import {niceDateDiff,} from '../../../util/data/time'
import {link,} from '../../../util/reddit/pageContext'
import {useSetting,} from '../../../util/ui/hooks'
import {classes, mountPopup,} from '../../../util/ui/reactMount'
import {getCommentHistoryData, getSubmissionHistoryData, getUserInfo,} from '../moduleapi'
import type {CommentHistoryData, SubmissionHistoryData,} from '../schema'

import {AccountTable,} from './AccountTable'
import css from './historybutton.module.css'
import {sortByCountWithPinned,} from './HistoryPopup.helpers'
import {type ProgressiveLoad, useProgressiveLoad,} from './useProgressiveLoad'

/** Props for the HistoryPopup component. */
interface HistoryPopupProps {
	/** The Reddit username to show history for. */
	user: string
	/** The current subreddit context, used to highlight matching rows; null if not on a sub page. */
	subreddit: string | null
	/** Where the popup should initially appear on screen. */
	initialPosition: {top: number; left: number}
	onClose?: () => void
}

/** Returns base URLSearchParams shared by all Reddit search URLs: sort, feature, and optionally include_over_18. */
function baseSearchParams (includeNsfw: boolean,): URLSearchParams {
	return new URLSearchParams({
		sort: 'new',
		feature: 'legacy_search',
		...(includeNsfw ? {include_over_18: 'on',} : {}),
	},)
}

/**
 * Returns a CSS class name to visually flag over-representation in a single domain or subreddit.
 * Applies `warning` when ratio >= 10 % (with more than 4 posts), and `danger` when >= 20 %.
 */
const ratioClassName = (ratio: number, rawCount: number,) =>
	ratio >= 0.1 && rawCount > 4 ? (ratio >= 0.2 ? css.danger : css.warning) : ''

/** Formats a number with the reader's locale digit grouping (e.g. `23784` -> `'23,784'`). */
const formatCount = (value: number,) => value.toLocaleString()

/** Formats a decimal ratio as a rounded percentage string (e.g. `0.253` -> `'25%'`). */
const asPercentage = (ratio: number,) => `${Math.round(ratio * 100,)}%`

/**
 * Shows whether a history listing is still loading or stopped early. Renders nothing once complete.
 * @param load The listing's load state.
 * @param noun What is loading, for the messages shown before the first page arrives.
 */
function LoadProgress ({load, noun,}: {load: ProgressiveLoad<unknown>; noun: string},) {
	if (load.done) { return null }
	if (load.failed) {
		return load.data
			? (
				<span className={css.incomplete} role="status">
					{' '}(incomplete: loading stopped after an error, so percentages are hidden)
				</span>
			)
			: <span className={css.loadError}>, {noun} failed to load</span>
	}
	return (
		<span
			className={css.loading}
			role="status"
			title="Percentages and highlights appear once the full history has loaded."
		>
			<span className={css.spinner} aria-hidden="true" />
			{load.data ? 'loading...' : `loading ${noun}...`}
		</span>
	)
}

/**
 * Renders a draggable window with tables showing domain and subreddit breakdown for the user's submission
 * and (optionally) comment history.
 */
export function HistoryPopup ({user, subreddit: currentSubreddit, initialPosition, onClose,}: HistoryPopupProps,) {
	const commentCount = parseInt(useSetting(historyButton, 'commentCount', '1000',), 10,)
	const includeNsfwSearches = useSetting(historyButton, 'includeNsfwSearches', false,)
	const alwaysComments = useSetting(historyButton, 'alwaysComments', true,)
	// Off by default: moving a row out of count order changes a layout moderators have long relied on.
	const pinnedSubreddit = useSetting(historyButton, 'pinCurrentSubreddit', false,) ? currentSubreddit : null

	// Each listing takes up to ~10 sequential requests, so the tables render from the first page
	// and fill in as the rest arrive. Anything computed against the total (percentages, ratio
	// highlights, removed/OP shares) waits for the listing to finish: a partial total would make
	// a share look bigger or smaller than it is, especially if a later page fails.
	const userInfo = useProgressiveLoad(() => getUserInfo(user,), [user,],)
	const submissionLoad = useProgressiveLoad<SubmissionHistoryData>(
		(report,) => getSubmissionHistoryData(user, report,),
		[user,],
	)
	const commentLoad = useProgressiveLoad<CommentHistoryData>(
		(report,) => getCommentHistoryData(user, commentCount, report,),
		[user, commentCount,],
	)
	const submissionData = submissionLoad.data
	const commentData = commentLoad.data
	const submissionsComplete = submissionLoad.done
	const commentsComplete = commentLoad.done

	const [commentReportShown, setCommentReportShown,] = useState(alwaysComments,)

	if (!submissionData) {
		return (
			<Window title={`u/${user}`} draggable initialPosition={initialPosition} onClose={onClose}>
				<div className={css.windowContent}>
					{submissionLoad.failed
						? `Couldn't load u/${user}'s history. The account may be suspended or shadowbanned.`
						: 'Loading...'}
				</div>
			</Window>
		)
	}

	/** Ratio highlight for a submission table row, withheld until every submission has loaded. */
	const submissionRatioClass = (ratio: number, count: number,) =>
		submissionsComplete ? ratioClassName(ratio, count,) : ''

	const hasSecondRow = (commentReportShown && commentData != null)
		|| Object.keys(submissionData.textLinkDomains,).length > 0

	const hasSubmittedAccounts = Object.keys(submissionData.accounts,).length > 0
	const hasSelfpostAccounts = Object.keys(submissionData.textLinkAccounts,).length > 0
	const hasCommentAccounts = commentReportShown && commentData != null
		&& Object.keys(commentData.linkAccounts,).length > 0

	return (
		<Window
			title={`u/${user}`}
			draggable
			initialPosition={initialPosition}
			onClose={onClose}
		>
			<div className={css.windowContent}>
				<div className={css.headerRow}>
					<span>
						<a href={link(`/user/${user}`,)} target="_blank" rel="noreferrer">{user}</a> {userInfo.data && (
							<span>
								({formatCount(userInfo.data.submissionKarma,)} | {formatCount(
									userInfo.data.commentKarma,
								)})
							</span>
						)}
					</span>
					{!commentReportShown && (
						<GeneralButton onClick={() => setCommentReportShown(true,)}>
							comment history
						</GeneralButton>
					)}
				</div>
				{userInfo.data && <span>redditor for {niceDateDiff(userInfo.data.createdAt,)}</span>}
				{userInfo.failed && <span className={css.loadError}>account details failed to load</span>}
				<p className={css.disclaimer}>
					<strong>Disclaimer:</strong> The information shown below is an <i>indication</i>{' '}
					not a complete picture, it lacks the context you would get from having a look at a person{'\''}s
					profile.
				</p>
				<b>Available history:</b> {formatCount(submissionData.total,)} submissions
				<LoadProgress load={submissionLoad} noun="submission history" />
				{commentReportShown && (
					<>
						{commentData && <span>, {formatCount(commentData.total,)} comments</span>}
						<LoadProgress load={commentLoad} noun="comment history" />
					</>
				)}
				{submissionsComplete && submissionData.total > 0 && (
					<div className={css.opStat}>
						<b>Removed:</b>{' '}
						<span
							className={ratioClassName(
								submissionData.removed / submissionData.total,
								submissionData.removed,
							)}
							title="Posts removed by moderators, AutoModerator, or Reddit. Posts the user deleted themselves are not counted. Removed comments can't be counted: Reddit leaves them out of the history for non-moderators of the subreddit."
						>
							{submissionData.removed} of {submissionData.total} posts (
							{asPercentage(submissionData.removed / submissionData.total,)})
						</span>
					</div>
				)}
				{commentReportShown && commentsComplete && commentData && commentData.total > 0 && (
					<div className={css.opStat}>
						<b>Commented as OP:</b> {commentData.opCount} of {commentData.total} comments (
						{asPercentage(commentData.opCount / commentData.total,)})
						{commentData.deletedPostCount > 0 && (
							<span
								className={css.opStatDeleted}
								title="Reddit hides who wrote a deleted post, so some of these may be on the user's own deleted posts."
							>
								{' '}+{commentData.deletedPostCount} on deleted posts, up to {asPercentage(
									(commentData.opCount + commentData.deletedPostCount) / commentData.total,
								)}
							</span>
						)}
					</div>
				)}
			</div>
			<div className={css.row}>
				<div>
					<table className={css.table}>
						<thead>
							<tr>
								<th>domain submitted from</th>
								<th>count</th>
								{submissionsComplete && <th>%</th>}
							</tr>
						</thead>
						<tbody>
							{Object.entries(submissionData.domains,)
								.sort(([_, a,], [__, b,],) => b.count - a.count)
								.map(([domain, {count,},],) => {
									const ratio = count / submissionData.total
									const className = submissionRatioClass(ratio, count,)

									const domainSearchQuery = baseSearchParams(includeNsfwSearches,)
									let domainSearchURL
									const selfDomainMatch = domain.match(/^self\.(\w+)$/,)
									if (selfDomainMatch) {
										domainSearchQuery.set('q', `author:${user} is_self:1`,)
										domainSearchQuery.set('restrict_sr', 'on',)
										domainSearchURL = `/r/${selfDomainMatch[1]}/search?${domainSearchQuery}`
									} else {
										domainSearchQuery.set('q', `author:${user} site:${domain} is_self:0`,)
										domainSearchQuery.set('restrict_sr', 'off',)
										domainSearchURL = `/search?${domainSearchQuery}`
									}
									domainSearchURL = link(domainSearchURL,)

									return (
										<tr key={domain} className={className}>
											<td>
												<a
													target="_blank"
													rel="noreferrer"
													href={domainSearchURL}
													title={`view links ${user} recently submitted from '${domain}'`}
												>
													{domain}
												</a>
											</td>
											<td>{count}</td>
											{submissionsComplete && <td>{asPercentage(ratio,)}</td>}
										</tr>
									)
								},)}
						</tbody>
					</table>
				</div>
				<div>
					<table className={css.table}>
						<thead>
							<tr>
								<th>subreddit submitted to</th>
								<th>count</th>
								{submissionsComplete && <th>%</th>}
								<th>karma</th>
								<th title="posts removed by moderators, AutoModerator, or Reddit">removed</th>
							</tr>
						</thead>
						<tbody>
							{sortByCountWithPinned(
								Object.entries(submissionData.subreddits,),
								(s,) => s.count,
								pinnedSubreddit,
							)
								.map(([subreddit, {count, karma, removed,},],) => {
									const ratio = count / submissionData.total
									const subredditSearchQuery = baseSearchParams(includeNsfwSearches,)
									subredditSearchQuery.set('q', `author:${user}`,)
									subredditSearchQuery.set('restrict_sr', 'on',)
									const searchURL = link(`/r/${subreddit}/search?${subredditSearchQuery}`,)

									return (
										<tr
											key={subreddit}
											className={classes(
												submissionRatioClass(ratio, count,),
												subreddit === currentSubreddit && css.currentSubreddit,
												subreddit === pinnedSubreddit && css.pinnedSubreddit,
											)}
										>
											<td>
												<a
													target="_blank"
													rel="noreferrer"
													href={searchURL}
													title={`view links ${user} recently submitted to /r/${subreddit}`}
												>
													{subreddit}
												</a>
											</td>
											<td>{count}</td>
											{submissionsComplete && <td>{asPercentage(ratio,)}</td>}
											<td>{formatCount(karma,)}</td>
											<td>{removed || ''}</td>
										</tr>
									)
								},)}
						</tbody>
					</table>
				</div>
			</div>
			{(hasSubmittedAccounts || hasSelfpostAccounts || hasCommentAccounts) && (
				<div className={css.row}>
					{hasSubmittedAccounts && (
						<div>
							<AccountTable
								heading="account behind submitted links"
								accounts={submissionData.accounts}
								{...(submissionsComplete ? {total: submissionData.total,} : {})}
								ratioClassName={ratioClassName}
								asPercentage={asPercentage}
							/>
						</div>
					)}
					{hasSelfpostAccounts && (
						<div>
							<AccountTable
								heading="account linked in selfposts"
								accounts={submissionData.textLinkAccounts}
							/>
						</div>
					)}
					{hasCommentAccounts && (
						<div>
							<AccountTable heading="account linked in comments" accounts={commentData.linkAccounts} />
						</div>
					)}
				</div>
			)}
			{hasSecondRow && (
				<div className={css.row}>
					{commentReportShown && commentData && (
						<div>
							<table className={css.table}>
								<thead>
									<tr>
										<th>subreddit commented in</th>
										<th>count</th>
										{commentsComplete && <th>%</th>}
									</tr>
								</thead>
								<tbody>
									{sortByCountWithPinned(
										Object.entries(commentData.subreddits,),
										(c,) => c,
										pinnedSubreddit,
									)
										.map(([subreddit, count,],) => {
											const ratio = count / commentData.total
											return (
												<tr
													key={subreddit}
													className={classes(
														commentsComplete && ratioClassName(ratio, count,),
														subreddit === currentSubreddit && css.currentSubreddit,
														subreddit === pinnedSubreddit && css.pinnedSubreddit,
													)}
												>
													<td>{subreddit}</td>
													<td>{count}</td>
													{commentsComplete && <td>{asPercentage(ratio,)}</td>}
												</tr>
											)
										},)}
								</tbody>
							</table>
						</div>
					)}
					{commentReportShown && commentData && Object.keys(commentData.linkDomains,).length > 0 && (
						<div>
							<table className={css.table}>
								<thead>
									<tr>
										<th>domain linked in comments</th>
										<th>count</th>
									</tr>
								</thead>
								<tbody>
									{Object.entries(commentData.linkDomains,)
										.sort(([_, a,], [__, b,],) => b.count - a.count)
										.map(([domain, {count,},],) => (
											<tr key={domain}>
												<td>
													<a
														target="_blank"
														rel="noreferrer"
														href={`https://${domain}`}
													>
														{domain}
													</a>
												</td>
												<td>{count}</td>
											</tr>
										))}
								</tbody>
							</table>
						</div>
					)}
					{Object.keys(submissionData.textLinkDomains,).length > 0 && (
						<div>
							<table className={css.table}>
								<thead>
									<tr>
										<th>domain linked in selfposts</th>
										<th>count</th>
									</tr>
								</thead>
								<tbody>
									{Object.entries(submissionData.textLinkDomains,)
										.sort(([_, a,], [__, b,],) => b.count - a.count)
										.map(([domain, {count,},],) => (
											<tr key={domain}>
												<td>
													<a
														target="_blank"
														rel="noreferrer"
														href={`https://${domain}`}
													>
														{domain}
													</a>
												</td>
												<td>{count}</td>
											</tr>
										))}
								</tbody>
							</table>
						</div>
					)}
				</div>
			)}
		</Window>
	)
}

/**
 * Mounts a {@link HistoryPopup} through the shared popup registry and returns a cleanup
 * function. Deduplicated per user: re-opening the same user's history reveals the live
 * popup (recovering it on-screen if it was dragged out of view) instead of mounting a
 * duplicate. Wraps the popup in the Redux `Provider` since `mountPopup` creates a fresh
 * React root that does not inherit the trigger button's context.
 * @param props Popup props; `onClose` is supplied by the popup manager.
 */
export function showHistoryPopup (props: Omit<HistoryPopupProps, 'onClose'>,) {
	return mountPopup(
		(onClose,) => (
			<Provider store={store}>
				<HistoryPopup {...props} onClose={onClose} />
			</Provider>
		),
		undefined,
		`history:${props.user}`,
	)
}
