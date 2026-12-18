'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '../..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const localesDir = 'packages/beacon-types/src/i18n/locales'
const codes = fs
  .readdirSync(path.join(root, localesDir))
  .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
  .map((name) => name.slice(0, -'.ts'.length))
  .sort()

// Public entry points that re-export every built-in catalog by name. Beacon UI
// exports its own enMessages UI catalog, so it re-exports only the other locales.
const entryPoints = [
  ['packages/beacon-types/src/i18n/index.ts', []],
  ['packages/beacon-core/src/index.ts', []],
  ['packages/beacon-dapp/src/index.ts', []],
  ['packages/beacon-ui/src/i18n/messages.ts', ['en']],
  ['packages/beacon-ui/src/index.ts', ['en']]
]

const exportedValues = (source) =>
  [...source.matchAll(/\bexport\s*\{([^}]*)\}/g)].flatMap(([, names]) =>
    names
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name && !name.startsWith('type '))
      .map((name) => name.split(/\s+as\s+/).pop())
  )

test('every locale file is a registered built-in locale', () => {
  assert.ok(codes.includes('en'))
  const index = read(`${localesDir}/index.ts`)
  for (const code of codes) {
    assert.match(index, new RegExp(`import \\{ ${code}Messages \\} from '\\./${code}'`), code)
    assert.match(index, new RegExp(`^\\s*${code}: ${code}Messages,?$`, 'm'), code)
  }
  const registered = [...index.matchAll(/^\s*([a-z]{2,3}(?:-[A-Za-z]+)?): \w+Messages,?$/gm)]
  assert.deepEqual(registered.map(([, code]) => code).sort(), codes)
})

test('every built-in locale is re-exported from each public entry point', () => {
  const missing = entryPoints.flatMap(([file, exempt]) => {
    const exported = new Set(exportedValues(read(file)))
    return codes
      .filter((code) => !exempt.includes(code) && !exported.has(`${code}Messages`))
      .map((code) => `${file}: ${code}Messages`)
  })
  assert.deepEqual(missing, [])
})

test('the catalog test validates every built-in locale', () => {
  const source = read('packages/beacon-types/__tests__/i18n.test.ts')
  const list = source.match(/const expectedLocaleCodes = \[([^\]]*)\]/)
  assert.ok(list, 'expectedLocaleCodes not found')
  const expected = [...list[1].matchAll(/'([^']+)'/g)].map(([, code]) => code).sort()
  assert.deepEqual(expected, codes)
})
