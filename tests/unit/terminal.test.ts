import { expect, it, vi } from 'vitest'
import { Terminals } from '../../src/main/terminal'

/** Stands in for a shell. It only ends when the test says so. */
function fakePty() {
  const onExit: (() => void)[] = []
  return {
    kill: vi.fn<(signal?: string) => void>(),
    resize: vi.fn<(cols: number, rows: number) => void>(),
    write: vi.fn<(data: string) => void>(),
    onData: () => {},
    onExit: (handler: () => void) => void onExit.push(handler),
    exit: () => onExit.forEach((handler) => handler())
  }
}
const shells = vi.hoisted(() => [] as ReturnType<typeof fakePty>[])
vi.mock('node-pty', () => ({
  spawn: () => {
    const pty = fakePty()
    shells.push(pty)
    return pty
  }
}))

// Closing the window ends all terminals, and quitting right after does so again.
it('ends each terminal once, and leaves it alone afterwards', async () => {
  const terminals = new Terminals({}, () => {}, () => {})
  const [first, second] = [terminals.create('.', 80, 24), terminals.create('.', 80, 24)]
  terminals.close(first)
  const closing = Promise.all([terminals.closeAll(), terminals.closeAll()])
  terminals.close(second)
  terminals.resize(second, 100, 30)
  terminals.write(second, 'x')
  for (const pty of shells) {
    expect(pty.kill).toHaveBeenCalledTimes(1)
    expect([pty.resize.mock.calls, pty.write.mock.calls]).toEqual([[], []])
    pty.exit()
  }
  await closing
  expect(terminals.anyRunning).toBe(false)
})
