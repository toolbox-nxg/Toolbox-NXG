/** Shared stacking order for Toolbox windows, so the most recently used one sits on top. */

// Must match --toolbox-z-window in css/base.css. Raised windows count upward from
// here, staying below --toolbox-z-popup so menus, spinners and toasts remain on top.
const BASE_Z_INDEX = 2147480001
const MAX_Z_INDEX = 2147483000

const POSITIONED = new Set(['relative', 'absolute', 'fixed', 'sticky',],)

let topZIndex = BASE_Z_INDEX
const openWindows = new Set<HTMLElement>()

/**
 * Returns the element whose z-index actually decides where `el` stacks on the page:
 * the outermost positioned, z-indexed ancestor (e.g. a drawer or backdrop wrapping a
 * Window), or `el` itself. Raising an inner element would only reorder it within
 * that wrapper's stacking context.
 */
export function stackingRoot (el: HTMLElement,): HTMLElement {
	let root = el
	for (let node = el.parentElement; node; node = node.parentElement) {
		const style = getComputedStyle(node,)
		if (POSITIONED.has(style.position,) && /^-?\d+$/.test(style.zIndex,)) {
			root = node
		}
	}
	return root
}

/** Tracks `el` as an open window so renumbering can include it. Returns an unregister function. */
export function registerWindow (el: HTMLElement,): () => void {
	openWindows.add(el,)
	return () => {
		openWindows.delete(el,)
	}
}

/**
 * Raises `el` above every other Toolbox window. A no-op when it is already on top,
 * so repeated clicks inside the same window don't burn through the z-index range.
 */
export function bringWindowToFront (el: HTMLElement,): void {
	if (el.style.zIndex === String(topZIndex,)) { return }
	if (topZIndex >= MAX_Z_INDEX) {
		renumberWindows()
	}
	topZIndex += 1
	el.style.zIndex = String(topZIndex,)
}

// Reassigns compact z-indexes to the open windows, keeping their current order,
// once the counter nears the ceiling.
function renumberWindows (): void {
	const ordered = [...openWindows,]
		.filter((el,) => el.isConnected)
		.sort((a, b,) => (Number(a.style.zIndex,) || 0) - (Number(b.style.zIndex,) || 0))
	topZIndex = BASE_Z_INDEX
	for (const el of ordered) {
		topZIndex += 1
		el.style.zIndex = String(topZIndex,)
	}
}
