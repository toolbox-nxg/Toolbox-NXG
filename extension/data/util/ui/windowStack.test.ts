import {describe, expect, it,} from 'vitest'
import {bringWindowToFront, registerWindow, stackingRoot,} from './windowStack'

function makeWindow (): HTMLElement {
	const el = document.createElement('div',)
	document.body.append(el,)
	registerWindow(el,)
	return el
}

describe('bringWindowToFront', () => {
	it('puts the clicked window above windows opened after it', () => {
		const a = makeWindow()
		const b = makeWindow()
		const c = makeWindow()
		for (const el of [a, b, c,]) { bringWindowToFront(el,) }
		expect(Number(c.style.zIndex,),).toBeGreaterThan(Number(a.style.zIndex,),)

		bringWindowToFront(a,)
		expect(Number(a.style.zIndex,),).toBeGreaterThan(Number(b.style.zIndex,),)
		expect(Number(a.style.zIndex,),).toBeGreaterThan(Number(c.style.zIndex,),)
	})

	it('does not change z-index when the window is already on top', () => {
		const a = makeWindow()
		bringWindowToFront(a,)
		const z = a.style.zIndex
		bringWindowToFront(a,)
		expect(a.style.zIndex,).toBe(z,)
	})
})

describe('stackingRoot', () => {
	it('returns the outermost positioned, z-indexed ancestor', () => {
		const drawer = document.createElement('div',)
		drawer.style.position = 'fixed'
		drawer.style.zIndex = '5'
		const inner = document.createElement('div',)
		const win = document.createElement('div',)
		inner.append(win,)
		drawer.append(inner,)
		document.body.append(drawer,)
		expect(stackingRoot(win,),).toBe(drawer,)
	})

	it('returns the element itself when no ancestor creates a stacking context', () => {
		const win = document.createElement('div',)
		document.body.append(win,)
		expect(stackingRoot(win,),).toBe(win,)
	})
})
