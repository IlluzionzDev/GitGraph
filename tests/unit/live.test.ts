import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LiveStore, type Source } from '../../src/renderer/src/lib/liveStore'
import { rowGeometry } from '../../src/renderer/src/lib/rowGeometry'

const nothing = (): void => {}

/** Counts how often it is asked, and answers with that number. */
function counter(every: number | (() => number) = 1000) {
  const source = { asked: 0, known: [] as (string | null)[], fail: null as string | null }
  const load: Source<number>['load'] = async (known) => {
    source.known.push(known)
    source.asked++
    if (source.fail) throw new Error(source.fail)
    return { version: String(source.asked), value: source.asked }
  }
  return Object.assign(source, { load, every: typeof every === 'number' ? () => every : every })
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('LiveStore', () => {
  it('asks again only while someone is watching', async () => {
    const store = new LiveStore()
    const source = counter()
    const stop = store.watch('a', source, nothing)
    await vi.advanceTimersByTimeAsync(2500)
    expect(source.asked).toBe(3)
    expect(source.known).toEqual([null, '1', '2'])
    expect(store.get('a').value).toBe(3)
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(source.asked).toBe(3)
    // What was there is shown at once, and read again because it is old.
    store.watch('a', source, nothing)
    expect(store.get('a').value).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.get('a').value).toBe(4)
  })

  it('does not ask again when it is shown again shortly after', async () => {
    const store = new LiveStore()
    const source = counter()
    store.watch('a', source, nothing)()
    await vi.advanceTimersByTimeAsync(500)
    store.watch('a', source, nothing)
    await vi.advanceTimersByTimeAsync(400)
    expect(source.asked).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(source.asked).toBe(2)
  })

  it('shares one request between everyone who shows the same thing', async () => {
    const store = new LiveStore()
    const source = counter()
    store.watch('a', source, nothing)
    store.watch('a', source, nothing)
    await vi.advanceTimersByTimeAsync(1500)
    expect(source.asked).toBe(2)
  })

  it('rests while the window cannot be seen, and catches up after', async () => {
    const store = new LiveStore()
    const source = counter()
    store.watch('a', source, nothing)
    await vi.advanceTimersByTimeAsync(100)
    store.setVisible(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(source.asked).toBe(1)
    store.setVisible(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(source.asked).toBe(2)
  })

  it('only says that something changed when it did', async () => {
    const store = new LiveStore()
    const changed = vi.fn()
    store.watch('a', { load: async (known) => (known ? { version: '1' } : { version: '1', value: 'x' }), every: () => 1000 }, changed)
    await vi.advanceTimersByTimeAsync(5500)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('keeps the last value when something goes wrong, and waits longer every time', async () => {
    const store = new LiveStore()
    const source = counter(10_000)
    store.watch('a', source, nothing)
    await vi.advanceTimersByTimeAsync(1)
    source.fail = 'No network'
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.get('a')).toMatchObject({ value: 1, error: { message: 'No network' } })
    expect(source.asked).toBe(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(source.asked).toBe(4)
    source.fail = null
    await store.refresh('a')
    expect(store.get('a')).toEqual({ value: 5, error: null })
  })

  it('drops an answer that was asked for before a change', async () => {
    const store = new LiveStore()
    const answers: ((value: string) => void)[] = []
    const load = () => new Promise<{ version: string; value: string }>((done) => answers.push((value) => done({ version: value, value })))
    store.watch('a', { load, every: () => 1000 }, nothing)
    answers[0]!('open')
    await vi.advanceTimersByTimeAsync(1000)
    // It is being read again when someone closes it here.
    store.patch<string>('a', () => 'closed')
    answers[1]!('open')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get('a').value).toBe('closed')
    answers[2]!('closed for real')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get('a').value).toBe('closed for real')
  })

  it('reads once more when it is asked to refresh in the middle of reading', async () => {
    const store = new LiveStore()
    const source = counter(Infinity)
    store.watch('a', source, nothing)
    await store.refresh('a')
    expect(source.asked).toBe(2)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(source.asked).toBe(2)
  })

  it('forgets the oldest values that nothing shows', async () => {
    const store = new LiveStore()
    for (let i = 0; i < 70; i++) {
      const stop = store.watch(`k${i}`, counter(), nothing)
      await vi.advanceTimersByTimeAsync(0)
      if (i > 0) stop()
    }
    expect(store.get('k0').value).not.toBeNull()
    expect(store.get('k5').value).toBeNull()
    expect(store.get('k69').value).not.toBeNull()
  })
})

describe('rowGeometry', () => {
  it('leaves room between rows', () => {
    const { topOf, rowAt, height } = rowGeometry(10, 20, [{ after: 3, height: 100 }, { after: -1, height: 50 }, { after: 3, height: 10 }])
    expect([0, 3, 4, 9].map(topOf)).toEqual([50, 110, 240, 340])
    expect(height).toBe(360)
    expect([0, 49, 50, 69, 70, 129, 130, 239, 240, 359].map(rowAt)).toEqual([0, 0, 0, 0, 1, 3, 3, 3, 4, 9])
  })

  it('agrees with itself for every position', () => {
    const { topOf, rowAt, height } = rowGeometry(200, 7, Array.from({ length: 30 }, (_, i) => ({ after: (i * 37) % 200, height: (i * 13) % 90 })))
    for (let y = 0; y < height; y++) {
      const row = rowAt(y)
      expect(topOf(row)).toBeLessThanOrEqual(y)
      if (row < 199) expect(topOf(row + 1)).toBeGreaterThan(y)
    }
  })
})
