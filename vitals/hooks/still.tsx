import type { ElementTable, RenderElement } from 'claude-code'

/**
 * Wraps plain words and pictures of the panel in a button that does nothing.
 *
 * On the desktop a press on plain text starts selecting it, and while the mouse is held
 * near the panel's edge the browser scrolls the panel along, on its own and at a steady
 * pace. Text inside a button cannot be selected, so nothing starts. Only there: VS Code
 * and the phones draw a button's label alone, and would lose the pictures in it.
 */
export const stillOf = ({ Button }: Pick<ElementTable<'desktop'>, 'Button'>, isDesktop: boolean) =>
  (key: string, held: RenderElement): RenderElement =>
    !isDesktop ? held : <Button key={`still-${key}`.slice(0, 64)} plain onPress={async () => undefined}>{held}</Button>
