import { useEffect, useState } from 'react'
import type { HighlightRequest, HighlightResponse } from '../workers/highlight.worker'

export type Highlighted = Pick<HighlightResponse, 'lines' | 'colors'>

const NOTHING: Highlighted = { lines: null, colors: [] }

let worker: Worker | null = null
let nextId = 1
const waiting = new Map<number, (result: Highlighted) => void>()

function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('../workers/highlight.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }: MessageEvent<HighlightResponse>) => {
    waiting.get(data.id)?.(data)
    waiting.delete(data.id)
  }
  // Without colours a diff is still readable. The next file gets a new worker.
  worker.onerror = () => {
    worker?.terminate()
    worker = null
    for (const resolve of waiting.values()) resolve(NOTHING)
    waiting.clear()
  }
  return worker
}

/** Starts the highlighter before the first diff needs it. */
export const warmUp = (): void => void getWorker()

/** The files looked at when preparing. More would not say anything new. */
const PREPARE_FILES = 40

/** Gets the highlighter ready for files that are likely to be opened next, at a quiet moment. */
export function prepareHighlight(files: { path: string }[]): () => void {
  if (files.length === 0) return () => {}
  const id = requestIdleCallback(() =>
    getWorker().postMessage({ prepare: files.slice(0, PREPARE_FILES).map((file) => file.path) })
  )
  return () => cancelIdleCallback(id)
}

/** The start of a text, up to the last line that is needed. Colours depend on what is above, not below. */
export function firstLines(text: string, count: number): string {
  let end = -1
  for (let line = 0; line < count; line++) {
    end = text.indexOf('\n', end + 1)
    if (end === -1) return text
  }
  return text.slice(0, Math.max(end, 0))
}

/** Highlights a file in the background. Returns null until it is ready or when it is not supported. */
export function useHighlight(text: string | null, path: string, dark: boolean): Highlighted | null {
  const [result, setResult] = useState<{ text: string; dark: boolean; value: Highlighted } | null>(null)
  useEffect(() => {
    if (!text) return
    const id = nextId++
    waiting.set(id, (value) => setResult({ text, dark, value }))
    getWorker().postMessage({ id, text, path, dark } satisfies HighlightRequest)
    return () => {
      // Skips the file if the worker has not come to it yet.
      if (waiting.delete(id)) worker?.postMessage({ cancel: id })
    }
  }, [text, path, dark])
  // Never show colours that belong to an earlier version of the text.
  return result && result.text === text && result.dark === dark ? result.value : null
}
