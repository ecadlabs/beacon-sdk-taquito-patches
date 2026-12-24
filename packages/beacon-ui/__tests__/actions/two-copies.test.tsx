import { act, fireEvent } from '@testing-library/react'

// Two dApp bundles on one page each bring their own copy of beacon-ui, and both copies register
// in the one registry on globalThis. What a person does on a surface has to stay on that surface;
// only dispatchBeaconUiAction, which names no surface, goes to the latest one.

const loadCopy = async () => {
  vi.resetModules()

  return import('../../src')
}

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(50)
  })

/** The shadow root of the surface that shows `text`. */
const surface = (tag: 'beacon-alert' | 'beacon-toast', text: string): ShadowRoot => {
  const roots = Array.from(document.querySelectorAll(tag)).flatMap((host) => host.shadowRoot ?? [])
  const root = roots.find((candidate) =>
    candidate.querySelector('.info-title, .toast-label')?.textContent?.includes(text)
  )
  if (!root) {
    throw new Error(`no ${tag} shows "${text}"`)
  }

  return root
}

const control = (root: ShadowRoot, selector: string): HTMLElement => {
  const element = root.querySelector<HTMLElement>(selector)
  if (!element) {
    throw new Error(`no ${selector}`)
  }

  return element
}

describe('two copies of beacon-ui on one page', () => {
  let first: typeof import('../../src')
  let second: typeof import('../../src')

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    first = await loadCopy()
    second = await loadCopy()
  })

  afterEach(async () => {
    for (const copy of [first, second]) {
      copy.closeAlert()
      copy.closeToast()
    }
    await vi.advanceTimersByTimeAsync(400)
    vi.useRealTimers()
  })

  test.each<[string, (root: ShadowRoot) => void]>([
    [
      'the close button',
      (root) => fireEvent.click(control(root, '.button-icon[data-beacon-action="alert/close"]'))
    ],
    [
      'Enter on the close button',
      (root) =>
        fireEvent.keyDown(control(root, '.button-icon[data-beacon-action="alert/close"]'), {
          key: 'Enter'
        })
    ],
    ['Escape', (root) => fireEvent.keyDown(control(root, '[role="dialog"]'), { key: 'Escape' })],
    ['a backdrop click', (root) => fireEvent.click(control(root, '.alert-wrapper-show'))]
  ])('%s closes the alert it belongs to', async (_name, trigger) => {
    const closed: string[] = []
    first.openAlert({ title: 'first', closeButtonCallback: () => closed.push('first') })
    await settle()
    second.openAlert({ title: 'second', closeButtonCallback: () => closed.push('second') })
    await settle()

    trigger(surface('beacon-alert', 'first'))
    await settle()
    expect(closed).toEqual(['first'])

    // A dispatch names no alert. Once the first one has faded out, the second is the latest.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(second.dispatchBeaconUiAction({ type: 'alert/close' })).toBe(true)
    expect(closed).toEqual(['first', 'second'])
  })

  test.each<['first' | 'second', 'first' | 'second']>([
    ['first', 'second'],
    ['second', 'first']
  ])('a dispatch closes the open alert while the %s one fades out', async (fading, open) => {
    const copies = { first, second }
    const closed: string[] = []
    for (const name of ['first', 'second'] as const) {
      copies[name].openAlert({ title: name, closeButtonCallback: () => closed.push(name) })
      await settle()
    }

    fireEvent.click(
      control(surface('beacon-alert', fading), '.button-icon[data-beacon-action="alert/close"]')
    )
    await settle()
    expect(closed).toEqual([fading])

    expect(copies[open].dispatchBeaconUiAction({ type: 'alert/close' })).toBe(true)
    expect(closed).toEqual([fading, open])
  })

  test('Tab moves focus inside the alert it is pressed in', async () => {
    first.openAlert({ title: 'first' })
    await settle()
    second.openAlert({ title: 'second' })
    await settle()
    const root = surface('beacon-alert', 'first')
    const other = surface('beacon-alert', 'second')
    control(root, '.button-icon').focus()
    const untouched = other.activeElement

    fireEvent.keyDown(control(root, '[role="dialog"]'), { key: 'Tab' })

    expect(root.activeElement).toBe(control(root, '.info-button'))
    expect(other.activeElement).toBe(untouched)
  })

  test('a drag and the close button act on the toast they belong to', async () => {
    first.openToast({ body: 'first', state: 'finished' })
    await settle()
    second.openToast({ body: 'second', state: 'finished' })
    await settle()
    const wrapper = (text: string) => control(surface('beacon-toast', text), '[role="status"]')

    await act(async () => {
      fireEvent.mouseDown(wrapper('first'), { clientX: 100, clientY: 100 })
      fireEvent.mouseMove(document, { clientX: 130, clientY: 140 })
      fireEvent.mouseUp(document)
    })
    await settle()
    expect(wrapper('first').style.transform).toBe('translate3d(30px, 40px, 0px)')
    expect(wrapper('second').style.transform).toBe('translate3d(0px, 0px, 0px)')

    fireEvent.click(control(surface('beacon-toast', 'first'), '[data-beacon-action="toast/close"]'))
    await settle()
    expect(() => surface('beacon-toast', 'first')).toThrow()
    expect(() => surface('beacon-toast', 'second')).not.toThrow()
  })
})
