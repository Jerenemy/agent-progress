import type { EngineInterface } from 'claude-code'

import type { Phone } from '../types'
import { gb } from './health'
import { run } from './run'

/** Every simulator on this Mac. Without Xcode it says nothing: xcrun alone would offer to install it. */
export const PHONES_SCRIPT = `
xcode-select -p >/dev/null 2>&1 || exit 0
xcrun simctl list devices -j
`

/**
 * Turns one simulator off, or deletes it. It is looked at again first: the list on
 * screen may be a minute old, and one that is on may be in use by another chat.
 */
export const PHONE_SCRIPT = `
state=$(xcrun simctl list devices | grep -F "($2)")
[ -n "$state" ] || { echo gone; exit 0; }
case $1 in
  off)
    case $state in *'(Shutdown)'*) echo off; exit 0;; esac
    xcrun simctl shutdown "$2" && echo off;;
  delete)
    case $state in *'(Shutdown)'*) ;; *) echo on; exit 0;; esac
    xcrun simctl delete "$2" && echo deleted;;
esac
`

/** "com.apple.CoreSimulator.SimRuntime.iOS-26-5" as people say it: "iOS 26.5". */
const system = (runtime: string) => (runtime.split('.').pop() ?? '').replace('-', ' ').replaceAll('-', '.')

/** The ones that are on first, then the largest. Null when there is no list to read. */
export function parsePhones(out: string): Phone[] | null {
  try {
    const { devices } = JSON.parse(out) as { devices: Record<string, { udid: string; name: string; state: string; dataPathSize?: number }[]> }
    return Object.entries(devices)
      .flatMap(([runtime, all]) => all.map(d => ({ id: d.udid, name: d.name, system: system(runtime), isOn: d.state !== 'Shutdown', bytes: d.dataPathSize ?? 0 })))
      .filter(p => /^[0-9A-Fa-f-]{36}$/.test(p.id))
      .sort((a, b) => Number(b.isOn) - Number(a.isOn) || b.bytes - a.bytes)
  } catch {
    return null
  }
}

export async function listPhones($: EngineInterface): Promise<Phone[] | null> {
  return parsePhones((await run($, ['/bin/bash', '-c', PHONES_SCRIPT], 30_000)).stdout)
}

/** Does it, and says what came of it in one line. */
export async function handlePhone($: EngineInterface, what: 'off' | 'delete', phone: Phone) {
  const ran = await run($, ['/bin/bash', '-c', PHONE_SCRIPT, 'bash', what, phone.id], 120_000)
  const said: Record<string, string> = {
    off: `${phone.name} is off.`,
    deleted: `Deleted ${phone.name}, about ${gb(phone.bytes)}.`,
    on: `${phone.name} is on again, so it was not deleted. Turn it off first.`,
    gone: `${phone.name} was already gone.`,
  }
  $.ui.toast(said[ran.stdout.trim()] ?? `Could not ${what === 'off' ? 'turn off' : 'delete'} ${phone.name}.`)
}
