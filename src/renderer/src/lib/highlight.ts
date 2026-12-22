import { useEffect, useState } from 'react'
import type { HighlightRequest, HighlightResponse } from '../workers/highlight.worker'

export type Highlighted = Pick<HighlightResponse, 'lines' | 'colors'>

let worker: Worker | null = null
let nextId = 1
const waiting = new Map<number, (result: HighlightResponse) => void>()

function request(text: string, path: string, dark: boolean): Promise<HighlightResponse> {
  if (!worker) {
    worker = new Worker(new URL('../workers/highlight.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<HighlightResponse>) => {
      waiting.get(event.data.id)?.(event.data)
      waiting.delete(event.data.id)
    }
  }
  const id = nextId++
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    worker!.postMessage({ id, text, path, dark } satisfies HighlightRequest)
  })
}

/** Highlights a file in the background. Returns null until it is ready or when it is not supported. */
export function useHighlight(text: string | null, path: string, dark: boolean): Highlighted | null {
  const [result, setResult] = useState<{ text: string; dark: boolean; value: Highlighted } | null>(null)
  useEffect(() => {
    if (!text) return
    let current = true
    void request(text, path, dark).then((value) => {
      if (current) setResult({ text, dark, value })
    })
    return () => {
      current = false
    }
  }, [text, path, dark])
  // Never show colours that belong to an earlier version of the text.
  return result && result.text === text && result.dark === dark ? result.value : null
}
