import { expect, mock, test } from 'claude-code/testing'

test('a chat whose folder is gone runs its commands from the root, and says a failure once', async ($, on) => {
  const folders: (string | undefined)[] = []
  const lines: string[] = []
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', () => ({ value: { command: 'vitals' } }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'x' }))
  on('session.cwd', () => ({ value: '/gone' }))
  on('session.info', () => ({ value: { transcriptPath: '/home/.claude/projects/p/x.jsonl' } as never }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('store.keys', () => ({ value: [] }))
  on('store.set', () => ({ value: { isSet: true, version: 1 } as never }))
  on('store.get', (_, e) => ({ value: e.isVersioned ? { value: 0, version: 1 } : undefined }))
  on('process.run', (_, e) => {
    folders.push(e.init?.cwd)
    throw new Error('did not start')
  })
  on('ui.log', (_, e) => {
    if (e.to !== 'debug' && e.text.includes('did not start')) lines.push(e.text)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/gone', surface: null, isInteractive: false })
  for (let i = 0; i < 30; i += 1) await clock.advance(2000)

  expect(folders.length > 5).toBe(true)
  expect(folders.every(f => f === '/')).toBe(true)
  // One for the chats, one for the Mac's own figures.
  expect(new Set(lines).size).toBe(lines.length)
})
