'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

// The source cleanup removed all lint debt. Any allowance would let a
// regression pass in its file/rule bucket.
test('the source lint baseline grants no allowances', () => {
  const baseline = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../lint-baseline.json'), 'utf8')
  )
  assert.deepEqual(baseline, {})
})
