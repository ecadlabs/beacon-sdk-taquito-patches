'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '../..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const rootManifest = JSON.parse(read('package.json'))
const developmentNode = read('.nvmrc').trim()
const workflows = ['.github/workflows/ci.yml', '.github/workflows/release.yml']

test('.nvmrc names one Node major used by the dev container, release and fixed CI jobs', () => {
  assert.match(developmentNode, /^\d+$/)

  const image = read('.devcontainer/Dockerfile').match(/typescript-node:[^-\s]+-(\d+)-/)
  assert.ok(image, 'Dev container image does not name a Node major')
  assert.equal(image[1], developmentNode, '.devcontainer/Dockerfile')

  for (const workflow of workflows) {
    const source = read(workflow)
    for (const [, version] of source.matchAll(/node-version:\s*'?(\d+)'?\s*$/gm)) {
      assert.equal(version, developmentNode, `${workflow} node-version`)
    }
    for (const [, version] of source.matchAll(/matrix\.node\s*==\s*(\d+)/g)) {
      assert.equal(version, developmentNode, `${workflow} matrix.node condition`)
    }
  }
})

test('the CI matrix covers the development Node major and the minimum workspace engine', () => {
  const matrix = [...read('.github/workflows/ci.yml').matchAll(/^\s*- node:\s*(\d+)\s*$/gm)].map(
    ([, version]) => version
  )
  const minimum = rootManifest.engines.node.match(/^>=\s*(\d+)\./)
  assert.ok(minimum, `Unexpected engines.node range ${rootManifest.engines.node}`)
  assert.ok(matrix.includes(developmentNode), `CI matrix ${matrix} lacks ${developmentNode}`)
  assert.ok(matrix.includes(minimum[1]), `CI matrix ${matrix} lacks ${minimum[1]}`)
})

test('npm11.sh installs the npm version named by packageManager', () => {
  const declared = rootManifest.packageManager.match(/^npm@(\d+\.\d+\.\d+)$/)
  assert.ok(declared, `Unexpected packageManager ${rootManifest.packageManager}`)
  const runner = read('scripts/npm11.sh').match(/npm@(\d+\.\d+\.\d+)/)
  assert.ok(runner, 'scripts/npm11.sh does not pin an npm version')
  assert.equal(runner[1], declared[1])
  assert.equal(rootManifest.engines.npm, `>=${declared[1].split('.')[0]}.0.0`)
})

test('published package manifests do not restrict the Node engine', () => {
  const restricted = fs
    .readdirSync(path.join(root, 'packages'))
    .map((dir) => `packages/${dir}/package.json`)
    .filter((file) => fs.existsSync(path.join(root, file)))
    .filter((file) => {
      const manifest = JSON.parse(read(file))
      return !manifest.private && manifest.engines !== undefined
    })
  assert.deepEqual(restricted, [])
})
