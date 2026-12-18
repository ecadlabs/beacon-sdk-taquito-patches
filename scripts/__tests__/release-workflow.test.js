'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '../..')
const workflowsDir = path.join(root, '.github/workflows')

test('packages publish from release.yml through npm trusted publishing', () => {
  const release = fs.readFileSync(path.join(workflowsDir, 'release.yml'), 'utf8')
  assert.match(release, /^\s*id-token:\s*write\s*$/m)
  assert.match(release, /run:\s*\.\/scripts\/npm11\.sh run publish:packages\s*$/m)
})

test('no workflow or npm config supplies a long-lived npm token', () => {
  const files = fs
    .readdirSync(workflowsDir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => path.join('.github/workflows', name))
  for (const npmrc of [
    '.npmrc',
    ...fs.readdirSync(path.join(root, 'packages')).map((dir) => `packages/${dir}/.npmrc`)
  ]) {
    if (fs.existsSync(path.join(root, npmrc))) files.push(npmrc)
  }
  const offenders = files.filter((file) =>
    /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/i.test(fs.readFileSync(path.join(root, file), 'utf8'))
  )
  assert.deepEqual(offenders, [])
})
