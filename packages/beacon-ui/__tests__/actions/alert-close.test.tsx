import { act, fireEvent } from '@testing-library/react'
import { dispatchBeaconUiAction, getBeaconUiState, openAlert } from '../../src'

describe('alert close while fading out', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('the close button and the API run closeButtonCallback once', async () => {
    const closeButtonCallback = vi.fn()
    await act(async () => openAlert({ title: 'Heads up', closeButtonCallback }))
    const closeButton = document
      .querySelector('beacon-alert')
      ?.shadowRoot?.querySelector<HTMLElement>('[data-beacon-action="alert/close"]')
    expect(closeButton).toBeTruthy()

    await act(async () => {
      fireEvent.click(closeButton as HTMLElement)
    })
    // The alert stays mounted for its 300 ms fade-out; its controls are listed but disabled.
    await act(async () => {
      fireEvent.click(closeButton as HTMLElement)
    })
    expect(closeButtonCallback).toHaveBeenCalledOnce()
    expect(dispatchBeaconUiAction({ type: 'alert/close' })).toBe(false)
    expect(getBeaconUiState().alert.open).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(getBeaconUiState().actions).toEqual([])
  })
})
