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
  on('store.get', (_, e) => ((e.isVersioned ? { value: 0, version: 1 } : { value: undefined }) as never))
  on('process.run', (_, e) => {
    folders.push(e.init?.cwd)
    throw new Error('did not start')
  })
  on('ui.log', (_, e) => {
    if (e.to !== 'debug' && e.text.startsWith('vitals')) lines.push(e.text)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/gone', surface: null, isInteractive: false })
  for (let i = 0; i < 200; i += 1) await clock.advance(2000)

  expect(folders.length > 5).toBe(true)
  expect(folders.every(f => f === '/')).toBe(true)
  // One for the chats, one for the Mac's own figures.
  expect(lines.length > 0).toBe(true)
  expect(new Set(lines).size).toBe(lines.length)
})

test('one stalled look at the chats stays out of the chat, and only a long run of them is told, once', async ($, on) => {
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
  on('store.get', (_, e) => ((e.isVersioned ? { value: 0, version: 1 } : { value: undefined }) as never))
  on('process.run', (_, e) => {
    // The Mac's own figures cannot be read here either, and have lines of their own.
    if (e.argv.some(a => a.includes('vitals.log')) && !e.argv.some(a => a.includes('vitals reading'))) logged.push(e.argv.slice(6).join(' '))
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
  looks = 0
  for (let i = 0; i < 60; i += 1) await clock.advance(2000)
  // Asked less often each time, and two minutes of it are not worth a word.
  expect(looks > 1 && looks < 6).toBe(true)
  expect(lines).toEqual([])
  for (let i = 0; i < 150; i += 1) await clock.advance(2000)
  expect(lines.length).toBe(1)
})

test('sleep is no failure, and a store another chat is writing to is tried again', async ($, on) => {
  const lines: string[] = []
  const logged: string[] = []
  let refusals = 0
  let isAsleep = false
  let isSaved = false
  let wake: (() => void) | undefined
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', () => ({ value: { command: 'vitals' } }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'x' }))
  on('session.cwd', () => ({ value: '/w' }))
  on('session.info', () => ({ value: { transcriptPath: '/home/.claude/projects/p/x.jsonl' } as never }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('store.keys', () => ({ value: [] }))
  on('store.get', (_, e) => ((e.isVersioned ? { value: 0, version: 1 } : { value: undefined }) as never))
  on('store.set', (_, e) => {
    if (e.key === 'claimedAt-3' && refusals < 2) {
      refusals += 1
      throw new Error('Lock file is already being held')
    }
    if (e.key === 'claimedAt-3') isSaved = true
    return { value: { isSet: true, version: 1 } as never }
  })
  on('process.run', async (_, e) => {
    if (e.argv.some(a => a.includes('vitals.log'))) logged.push(e.argv.slice(6).join(' '))
    if (isAsleep && e.argv.some(a => a.includes('sessions/*.json'))) {
      isAsleep = false
      await new Promise<void>(done => (wake = done))
      throw new Error('still running after 10000ms')
    }
    return { value: { stdout: '', stderr: '', code: 0 } as never }
  })
  on('ui.log', (_, e) => {
    if (e.to !== 'debug') lines.push(e.text)
    return { value: undefined }
  })

  await $.session.start({ cwd: '/w', surface: null, isInteractive: false })
  for (let i = 0; i < 20; i += 1) await clock.advance(500)
  expect(refusals).toBe(2)
  expect(isSaved).toBe(true)
  expect(lines.filter(l => l.includes('store.set'))).toEqual([])

  isAsleep = true
  for (let i = 0; i < 10 && wake === undefined; i += 1) await clock.advance(2000)
  expect(wake === undefined).toBe(false)
  await clock.advance(1_000_000)
  wake?.()
  for (let i = 0; i < 10; i += 1) await clock.advance(2000)
  expect(logged.some(l => l.includes('vitals chats: cut off by sleep'))).toBe(true)
  expect(logged.some(l => l.includes('vitals chats: failure'))).toBe(false)
})
