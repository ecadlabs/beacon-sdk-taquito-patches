'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../ui-interactions.mjs')
const file = '/repo/packages/beacon-ui/src/components/example.tsx'

test('every input handler in the UI packages dispatches a registered action', async () => {
  const { scan, violations, humanInputs, dispatchedInputs, UI_PACKAGES } = await load()
  const records = scan()
  const ui = (list) => list.filter((record) => UI_PACKAGES.includes(record.pkg))
  assert.deepEqual(
    violations(records).map((r) => `${r.file}:${r.line} ${r.event}`),
    [],
    'route these handlers through dispatchOwnAction()'
  )
  assert.ok(ui(humanInputs(records)).length > 0)
  assert.equal(ui(dispatchedInputs(records)).length, ui(humanInputs(records)).length)
})

test('a handler that changes state directly is reported', async () => {
  const { scanFile, violations } = await load()
  const source = `
    export const Bad = ({ onClose }) => {
      const [open, setOpen] = useState(false)
      return (
        <div>
          <div role="button" onClick={() => setOpen(!open)} />
          <button onKeyDown={onClose} />
          <div onClick={() => dispatchBeaconUiAction({ type: 'alert/close' })} />
          <a href="https://example.com">help</a>
        </div>
      )
    }`
  const found = violations(scanFile(file, 'beacon-ui', source)).map((r) => r.event)
  assert.deepEqual(found, ['onClick', 'onKeyDown', 'onClick', 'href'])
})

test('dispatching handlers, bound controls and propagation guards pass', async () => {
  const { scanFile, violations } = await load()
  const source = `
    export const Good = () => {
      const bind = useBeaconUiAction('button', { type: 'qr/copy' }, copy)
      const close = useBeaconUiHandler({ type: 'alert/close' }, onClose)
      return (
        <div onClick={() => close.dispatchOwnAction()}>
          <div onClick={(e) => e.stopPropagation()} onAnimationEnd={() => setDone(true)} />
          <button {...bind} />
        </div>
      )
    }`
  assert.deepEqual(violations(scanFile(file, 'beacon-ui', source)), [])
})

test('document listeners for pointer input must dispatch too', async () => {
  const { scanFile, violations } = await load()
  const source = `
    document.addEventListener('mousemove', (e) => setPosition([e.clientX, e.clientY]))
    window.addEventListener('resize', () => setWidth(window.innerWidth))`
  const found = violations(scanFile(file, 'beacon-ui', source)).map((r) => r.event)
  assert.deepEqual(found, ['mousemove'])
})
