'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const root = path.resolve(__dirname, '../..')
const configName = /^tsconfig.*\.json$/
// Packages whose sources and tests check indexed reads (#210). The option moves
// to the root tsconfig once every package is listed.
const uncheckedIndexPackages = ['beacon-core', 'beacon-transport-matrix']

// Every project that emits or typechecks repository TypeScript.
function projects() {
  const packages = fs.readdirSync(path.join(root, 'packages'))
  return [
    ...fs.readdirSync(root).filter((name) => configName.test(name)),
    ...packages.flatMap((name) =>
      fs
        .readdirSync(path.join(root, 'packages', name))
        .filter((file) => configName.test(file))
        .map((file) => `packages/${name}/${file}`)
    ),
    'packages/beacon-wallet/__tests__/tsconfig.typecheck.json'
  ]
}

function options(config) {
  const parsed = ts.getParsedCommandLineOfConfigFile(path.join(root, config), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
    }
  })
  assert.deepEqual(parsed.errors, [], config)

  return parsed.options
}

// Compiles one in-memory file with a project's options and returns its error codes.
function errorCodes(config, source) {
  const compilerOptions = { ...options(config), noEmit: true }
  const file = path.join(root, path.dirname(config), '__strictness_fixture__.ts')
  const host = ts.createCompilerHost(compilerOptions)
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (name, languageVersion, ...rest) =>
    path.resolve(name) === file
      ? ts.createSourceFile(name, source, languageVersion)
      : getSourceFile(name, languageVersion, ...rest)
  const program = ts.createProgram({ rootNames: [file], options: compilerOptions, host })
  const sourceFile = program.getSourceFile(file)

  return [
    ...program.getSyntacticDiagnostics(sourceFile),
    ...program.getSemanticDiagnostics(sourceFile)
  ]
    .filter(({ category }) => category === ts.DiagnosticCategory.Error)
    .map(({ code }) => code)
}

test('every project rejects unreachable code and unused labels', () => {
  for (const config of projects()) {
    const { allowUnreachableCode, allowUnusedLabels } = options(config)
    assert.deepEqual([allowUnreachableCode, allowUnusedLabels], [false, false], config)
  }
})

test('the shared options report unreachable code and unused labels as errors', () => {
  const codes = errorCodes(
    'tsconfig.json',
    [
      'export function value(): number {',
      '  return 1',
      '  return 2',
      '}',
      'export function scan(): void {',
      '  unused: for (let index = 0; index < 1; index++) {}',
      '}'
    ].join('\n')
  )

  assert.ok(codes.includes(7027), `missing unreachable-code error in ${codes}`)
  assert.ok(codes.includes(7028), `missing unused-label error in ${codes}`)
})

test('migrated packages reject unchecked indexed reads', () => {
  for (const name of uncheckedIndexPackages) {
    for (const config of projects().filter((file) => file.startsWith(`packages/${name}/`))) {
      assert.equal(options(config).noUncheckedIndexedAccess, true, config)
    }
    const codes = errorCodes(
      `packages/${name}/tsconfig.json`,
      [
        'const values: string[] = []',
        'const rooms: Record<string, string> = {}',
        'export const first: string = values[0]',
        "export const room: string = rooms['peer']"
      ].join('\n')
    )
    // One error for the array element and one for the record lookup.
    assert.deepEqual(
      codes.filter((code) => code === 2322),
      [2322, 2322],
      `${name} accepted an unchecked read: ${codes}`
    )
  }
})
