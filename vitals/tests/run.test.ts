import { expect, mock, test } from 'claude-code/testing'

import { VERSION } from '../hooks/run'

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
    if (e.to !== 'debug' && e.text.startsWith('vitals')) lines.push(e.text)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/gone', surface: null, isInteractive: false })
  for (let i = 0; i < 30; i += 1) await clock.advance(2000)

  expect(folders.length > 5).toBe(true)
  expect(folders.every(f => f === '/')).toBe(true)
  // One for the chats, one for the Mac's own figures.
  expect(lines.length > 0).toBe(true)
  expect(new Set(lines).size).toBe(lines.length)
})

test('one stalled look at the chats stays out of the chat, and three in a row are told once', async ($, on) => {
  let stalls = 1
  let looks = 0
  const logged: string[] = []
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
    if (e.argv.some(a => a.includes('vitals.log'))) logged.push(e.argv.slice(6).join(' '))
    if (!e.argv.some(a => a.includes('sessions/*.json'))) return { value: { stdout: '', stderr: '', code: 0 } as never }
    looks += 1
    if (looks <= stalls) throw new Error('still running after 10000ms')
    return { value: { stdout: '', stderr: '', code: 0 } as never }
  })
  on('ui.log', (_, e) => {
    if (e.to !== 'debug' && e.text.startsWith('vitals chats')) lines.push(e.text)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/gone', surface: null, isInteractive: false })
  for (let i = 0; i < 30; i += 1) await clock.advance(2000)

  expect(looks > 3).toBe(true)
  expect(lines).toEqual([])

  expect(logged[0]).toBe(`${VERSION} started `)
  expect(logged[1]).toContain('vitals chats: failure 1 in a row')
  expect(logged[1]).toContain(' failed')
  expect(logged[2]).toContain('working again after 1 failed')
  expect(logged.length).toBe(3)

  stalls = Infinity
  for (let i = 0; i < 30; i += 1) await clock.advance(2000)
  expect(lines.length).toBe(1)
})
