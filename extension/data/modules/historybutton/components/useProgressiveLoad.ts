/** React hook for a load that reports partial results before it finishes. */
import {type DependencyList, useEffect, useState,} from 'react'

/** State of a {@link useProgressiveLoad} load. */
export interface ProgressiveLoad<T,> {
	/** The latest partial or final result; null until the first report or completion. */
	data: T | null
	/** The load finished successfully and `data` is final. */
	done: boolean
	/** The load failed; `data` holds whatever arrived before the failure, if anything. */
	failed: boolean
}

/**
 * Runs `load` and tracks its progress reports and outcome. `load` receives a callback for partial
 * results, and its resolved value becomes the final `data`. The load restarts when `deps` change;
 * reports from a superseded or unmounted load are ignored.
 * @param load Starts the load; call `report` with each partial result.
 * @param deps Values that should restart the load when they change.
 */
export function useProgressiveLoad<T,> (
	load: (report: (data: T,) => void,) => Promise<T>,
	deps: DependencyList,
): ProgressiveLoad<T> {
	const [state, setState,] = useState<ProgressiveLoad<T>>({data: null, done: false, failed: false,},)

	useEffect(() => {
		let live = true
		setState({data: null, done: false, failed: false,},)
		load((data,) => {
			if (live) { setState({data, done: false, failed: false,},) }
		},).then(
			(data,) => {
				if (live) { setState({data, done: true, failed: false,},) }
			},
			() => {
				if (live) { setState((prev,) => ({data: prev.data, done: false, failed: true,})) }
			},
		)
		return () => {
			live = false
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps define when `load` changes
	}, deps,)

	return state
}
