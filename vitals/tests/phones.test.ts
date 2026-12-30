import { expect, mock, test } from 'claude-code/testing'

import { parsePhones } from '../hooks/phones'

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const GB = 1024 ** 3
const listOf = (isOn: boolean) => JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
  { udid: id(1), name: 'Small', state: 'Shutdown', dataPathSize: GB },
  { udid: id(2), name: 'Large', state: 'Shutdown', dataPathSize: 5 * GB },
  { udid: id(3), name: 'Live', state: isOn ? 'Booted' : 'Shutdown', dataPathSize: 2 * GB },
  { udid: 'x; rm -rf /', name: 'Odd', state: 'Shutdown' },
] } })

test('lists simulators that are on first, then the largest, and none with an odd id', () => {
  expect(parsePhones(listOf(true))?.map(p => p.name)).toEqual(['Live', 'Large', 'Small'])
  expect(parsePhones(listOf(true))?.[0]?.system).toBe('iOS 26.5')
  expect(parsePhones('')).toBe(null)
})

test('a simulator is turned off at one press, and deleted only after a yes', async ($, on) => {
  const did: string[] = []
  const logged: string[] = []
  const toasts: string[] = []
  const clock = mock.clock(on, { now: 1_000_000 })
  const sample = {
    at: 1_000_000, cores: 8, cpu: 10, cpuReadings: [10], load1: 0, load5: 0, memTotal: 16 * GB, swapUsed: 0, memUsed: GB, pressure: 1, heat: 0,
    batteryC: null, diskTotal: 100 * GB, diskFree: 50 * GB, byCpu: [], byMem: [], stuck: [], sims: [], dormant: [],
  }
  on('command.register', () => ({ value: { command: 'vitals' } }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.id', () => ({ value: 'x' }))
  on('session.cwd', () => ({ value: '/w' }))
  on('session.info', () => ({ value: { transcriptPath: '/home/.claude/projects/p/x.jsonl' } as never }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [{ id: 'vitals', isShown: true }] as never }))
  on('ui.toast', (_, e) => { toasts.push(e.text); return { value: undefined } })
  on('store.keys', () => ({ value: [] }))
  on('ui.log', (_, e) => { logged.push(`LOG ${e.text}`); return { value: undefined } })
  on('store.set', () => ({ value: { isSet: false, version: 1 } as never }))
  on('store.get', (_, e) => (e.isVersioned ? { value: 1_000_000, version: 1 } : { value: e.key === 'sample-3' ? sample : undefined }))
  on('process.run', (_, e) => {
    const [, , script = '', , ...args] = e.argv
    if (script.includes('vitals.log')) logged.push(args.join(' '))
    if (script.includes('simctl shutdown')) did.push(args.join(' '))
    const stdout = script.includes('devices -j') ? listOf(!did.includes(`off ${id(3)}`)) : args[0] === 'off' ? 'off\n' : args[0] === 'delete' ? 'deleted\n' : ''
    return { value: { stdout, stderr: '', exitCode: 0 } as never }
  })

  await $.session.start({ cwd: '/w', surface: 'desktop', isInteractive: true } as never)
  await $.session.attach({ surface: 'desktop', clientId: 'app' })
  for (let i = 0; i < 8; i += 1) await clock.advance(5000)
  const pane = await $.ui.mount({
    plugin: 'vitals', surface: 'desktop', component: 'Pane', requestId: 'vitals',
    props: { title: 'Vitals', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
  const drawn = async () => JSON.stringify(await pane.drawn())
  expect(logged.filter(l => l.startsWith('LOG'))).toEqual([])
  await pane.press({ key: 'tab-Simulators' })
  expect(await drawn()).toContain('1 on · 8.0 GB')

  await pane.press({ key: `sim-act-${id(3)}` })
  for (let i = 0; i < 10; i += 1) await clock.advance(10)
  expect(did).toEqual([`off ${id(3)}`])
  expect(await drawn()).toContain('0 on · 8.0 GB')

  // Two presses in the same spot ask, then keep.
  await pane.press({ key: `sim-act-${id(2)}` })
  expect(await drawn()).toContain('Delete its apps and data for good?')
  await pane.press({ key: `sim-act-${id(2)}` })
  expect(await drawn()).not.toContain('for good?')
  for (let i = 0; i < 10; i += 1) await clock.advance(10)
  expect(did.length).toBe(1)

  await pane.press({ key: `sim-act-${id(2)}` })
  await pane.press({ key: `sure-${id(2)}` })
  for (let i = 0; i < 10; i += 1) await clock.advance(10)
  expect(did).toEqual([`off ${id(3)}`, `delete ${id(2)}`])
  expect(toasts).toEqual(['Live is off.', 'Deleted Large, about 5.0 GB.'])

  // The clicks are written down once the panel has come to rest.
  for (let i = 0; i < 8; i += 1) await clock.advance(1500)
  const line = logged.find(l => l.includes('panel:')) ?? ''
  expect(line).toContain(`press sim-act-${id(3)}`)
  expect(line).toContain('draw Simulators at 0, 40 rows')
  await pane.unmount()
})
