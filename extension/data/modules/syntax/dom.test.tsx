/** Tests for the Syntax Highlighter's page-level find redirect. */

import {afterEach, beforeEach, describe, expect, it, vi,} from 'vitest'

import {redirectPageFindToEditor,} from './dom'

vi.mock('webextension-polyfill', () => ({
	default: {runtime: {getURL: (path: string,) => `chrome-extension://fake/${path}`,},},
}),)

let editorEl: HTMLElement
let outsideEl: HTMLElement
let stop: () => void
const openSearch = vi.fn()

function press (target: HTMLElement, init: KeyboardEventInit,) {
	const event = new KeyboardEvent('keydown', {bubbles: true, cancelable: true, ...init,},)
	target.dispatchEvent(event,)
	return event
}

beforeEach(() => {
	document.body.innerHTML = '<div id="editor"><input id="inside"></div><input id="outside">'
	editorEl = document.getElementById('editor',)!
	outsideEl = document.getElementById('outside',)!
	openSearch.mockClear()
	stop = redirectPageFindToEditor({
		contains: (node,) => node !== null && editorEl.contains(node,),
		openSearch,
	},)
},)

afterEach(() => stop())

describe('redirectPageFindToEditor', () => {
	it('opens the editor search instead of the browser find bar', () => {
		const ctrl = press(outsideEl, {key: 'f', ctrlKey: true,},)
		const cmd = press(document.body, {key: 'F', metaKey: true,},)

		expect(openSearch,).toHaveBeenCalledTimes(2,)
		expect(ctrl.defaultPrevented,).toBe(true,)
		expect(cmd.defaultPrevented,).toBe(true,)
	})

	it('leaves presses inside the editor to its own keymap', () => {
		const event = press(document.getElementById('inside',)!, {key: 'f', ctrlKey: true,},)

		expect(openSearch,).not.toHaveBeenCalled()
		expect(event.defaultPrevented,).toBe(false,)
	})

	it('ignores other shortcuts', () => {
		press(outsideEl, {key: 'f',},)
		press(outsideEl, {key: 'f', ctrlKey: true, shiftKey: true,},)
		press(outsideEl, {key: 'f', ctrlKey: true, altKey: true,},)
		press(outsideEl, {key: 'g', ctrlKey: true,},)

		expect(openSearch,).not.toHaveBeenCalled()
	})

	it('stops redirecting once removed', () => {
		stop()
		const event = press(outsideEl, {key: 'f', ctrlKey: true,},)

		expect(openSearch,).not.toHaveBeenCalled()
		expect(event.defaultPrevented,).toBe(false,)
	})
})
