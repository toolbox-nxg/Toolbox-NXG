/** Tests for the history popup filling in as pages arrive, and withholding shares until the history is complete. */

import {act, type ReactNode,} from 'react'
import {createRoot, type Root,} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, it, vi,} from 'vitest'

import type {SubmissionHistoryData,} from '../schema'

const api = vi.hoisted(() => ({
	getUserInfo: vi.fn(),
	getSubmissionHistoryData: vi.fn(),
	getCommentHistoryData: vi.fn(),
}))
vi.mock('../moduleapi', () => api,)
vi.mock('../../../shared/window/Window', () => ({
	Window: ({children,}: {children: ReactNode},) => <div>{children}</div>,
}),)
vi.mock('../../../util/ui/reactMount', () => ({
	classes: (...stuff: unknown[]) => stuff.flat().filter(Boolean,).join(' ',),
	mountPopup: vi.fn(),
}),)
vi.mock('../../../util/ui/hooks', () => ({
	useSetting: (_module: string, _name: string, fallback: unknown,) => fallback,
}),)
vi.mock('../../../store/index', () => ({default: {},}),)
vi.mock('../../../util/reddit/pageContext', () => ({link: (path: string,) => path,}),)
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

import {HistoryPopup,} from './HistoryPopup'

/** A promise whose settlement the test controls. */
function deferred<T,> () {
	let resolve!: (value: T,) => void
	let reject!: (error: unknown,) => void
	const promise = new Promise<T>((res, rej,) => {
		resolve = res
		reject = rej
	},)
	return {promise, resolve, reject,}
}

/** Submission totals with every post in r/foo from example.com, `removed` of them removed. */
function submissions (total: number, removed = 0,): SubmissionHistoryData {
	return {
		total,
		domains: {'example.com': {count: total,},},
		subreddits: {foo: {count: total, karma: total, removed,},},
		removed,
		textLinkDomains: {},
		accounts: {},
		textLinkAccounts: {},
	}
}

let root: Root | undefined
let host: HTMLElement

/** Renders the popup and flushes the initial effects. */
async function renderPopup () {
	host = document.createElement('div',)
	document.body.appendChild(host,)
	root = createRoot(host,)
	await act(async () => {
		root!.render(<HistoryPopup user="alice" subreddit={null} initialPosition={{top: 0, left: 0,}} />,)
	},)
}

/** Header cells of the popup's tables. */
const headers = () => Array.from(host.querySelectorAll('th',), (th,) => th.textContent,)

let submissionReport: (data: SubmissionHistoryData,) => void
let submissionResult: ReturnType<typeof deferred<SubmissionHistoryData>>

beforeEach(() => {
	api.getUserInfo.mockResolvedValue({createdAt: new Date(), submissionKarma: 1, commentKarma: 2,},)
	// Comments stay loading so the assertions only see the submission tables.
	api.getCommentHistoryData.mockReturnValue(new Promise(() => {},),)
	submissionResult = deferred<SubmissionHistoryData>()
	api.getSubmissionHistoryData.mockImplementation((_user: string, report: typeof submissionReport,) => {
		submissionReport = report
		return submissionResult.promise
	},)
},)

afterEach(() => {
	act(() => root?.unmount())
	root = undefined
	host.remove()
	vi.clearAllMocks()
},)

describe('HistoryPopup', () => {
	it('shows counts from the first page but holds back shares until every page has loaded', async () => {
		await renderPopup()
		expect(host.textContent,).toContain('Loading...',)

		await act(async () => submissionReport(submissions(5, 2,),))

		expect(host.textContent,).toContain('5 submissions',)
		expect(host.textContent,).toContain('loading...',)
		expect(headers(),).not.toContain('%',)
		expect(host.textContent,).not.toContain('Removed:',)
		expect(host.querySelector('tr.danger, tr.warning',),).toBeNull()

		await act(async () => submissionResult.resolve(submissions(8, 2,),))

		expect(host.textContent,).toContain('8 submissions',)
		expect(host.textContent,).not.toContain('loading...',)
		expect(headers(),).toContain('%',)
		expect(host.textContent,).toContain('Removed: 2 of 8 posts',)
	})

	it('keeps the partial counts but marks them incomplete when a later page fails', async () => {
		await renderPopup()
		await act(async () => submissionReport(submissions(5,),))
		await act(async () => submissionResult.reject(new Error('boom',),))

		expect(host.textContent,).toContain('5 submissions',)
		expect(host.textContent,).toContain('incomplete',)
		expect(headers(),).not.toContain('%',)
	})

	it('says the history could not load when the first page fails', async () => {
		await renderPopup()
		await act(async () => submissionResult.reject(new Error('boom',),))

		expect(host.textContent,).toContain('Couldn\'t load u/alice\'s history',)
	})
})
