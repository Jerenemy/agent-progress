import type { ClientSurface } from 'claude-code'

/** Nothing to see: it lies over the conversation while a card is open, and tells of a click there. */
export default function Cover(_: unknown, surface: ClientSurface<boolean>) {
  const { Box } = surface.elements
  if (surface.state === undefined) {
    surface.onPointer(e => {
      if (e.type === 'down') surface.post('outside')
    })
    surface.setState(true)
  }

  return <Box width="100%" height="100%" />
}
