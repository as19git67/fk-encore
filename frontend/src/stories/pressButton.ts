/** A story's `play`: clicks the button with this text or label as soon as it is there. */
export function pressButton(label: string) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }): Promise<void> => {
    for (let i = 0; i < 50; i++) {
      const button = [...canvasElement.ownerDocument.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').trim() === label || b.getAttribute('aria-label') === label)
      if (button) return button.click()
      await new Promise((r) => setTimeout(r, 100))
    }
  }
}
