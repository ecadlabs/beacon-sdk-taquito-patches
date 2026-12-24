#!/usr/bin/env node
// Inventory of every point where a person (or the environment) can change Beacon UI state,
// found by walking the TypeScript AST of packages/*/src. Also enforces that DOM handlers in
// the UI packages only run their own registered action (see packages/beacon-ui/src/actions).
//
//   node scripts/ui-interactions.mjs            table of interaction points
//   node scripts/ui-interactions.mjs --json     machine-readable records
//   node scripts/ui-interactions.mjs --check    exit 1 on handlers that do anything else
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(fileURLToPath(import.meta.url), '../..')

/** Packages whose DOM handlers must run a registered action. */
export const UI_PACKAGES = ['beacon-ui']
/**
 * The single function a UI handler may call to change state. `dispatchBeaconUiAction` is not
 * allowed: it can reach a control of another beacon-ui copy on the page.
 */
export const DISPATCH = 'dispatchOwnAction'
/** Helpers that only build handler objects which themselves dispatch. */
export const BINDERS = ['useBeaconUiAction', 'useDrag']
/** Calls that do not change UI state and may appear next to a dispatch. */
const NEUTRAL_CALLS = new Set([
  DISPATCH,
  'preventDefault',
  'stopPropagation',
  'min',
  'max',
  'getBoundingClientRect',
  'Boolean'
])
/** Events the browser fires without a person acting; they only drive presentation. */
const PRESENTATION_EVENTS = new Set(['onAnimationEnd', 'onTransitionEnd', 'onLoad', 'onError'])
const INPUT_EVENT =
  /^(click|dblclick|key|mouse|pointer|touch|drag|drop|input|change|focus|blur|wheel|contextmenu|paste|copy|cut)/i

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      return name === 'node_modules' || name === 'dist' ? [] : walk(path)
    }

    return /\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) ? [path] : []
  })

export const sourceFiles = (packagesDir = join(root, 'packages')) =>
  readdirSync(packagesDir)
    .filter((pkg) => statSync(join(packagesDir, pkg, 'src'), { throwIfNoEntry: false }))
    .flatMap((pkg) => walk(join(packagesDir, pkg, 'src')).map((file) => ({ pkg, file })))

const calleeName = (expr) => {
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text
  if (ts.isNonNullExpression(expr) || ts.isParenthesizedExpression(expr))
    return calleeName(expr.expression)

  return undefined
}

/** True when an expression is the value a function returns (through parens and ternaries). */
const isReturned = (node) => {
  const parent = node.parent
  if (!parent) return false
  if (ts.isParenthesizedExpression(parent) || ts.isConditionalExpression(parent))
    return isReturned(parent)
  if (ts.isReturnStatement(parent)) return true

  return ts.isArrowFunction(parent) && parent.body === node
}

const accessText = (expr, sf) => expr.getText(sf).replace(/\s+/g, ' ')

/** Find the function a handler identifier refers to, searching the enclosing file. */
const resolveFunction = (expr, sf) => {
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return expr
  if (!ts.isIdentifier(expr)) return undefined
  let found
  const visit = (node) => {
    if (found) return
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === expr.text &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      found = node.initializer
    } else if (ts.isFunctionDeclaration(node) && node.name?.text === expr.text) {
      found = node
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  return found
}

/** Names of every function called inside a handler body, nested arrows included. */
const callsIn = (fn) => {
  const names = []
  const visit = (node) => {
    if (ts.isCallExpression(node)) names.push(calleeName(node.expression) ?? '<expr>')
    if (ts.isNewExpression(node)) names.push(`new ${calleeName(node.expression) ?? '<expr>'}`)
    ts.forEachChild(node, visit)
  }
  if (fn.body) visit(fn.body)

  return names
}

const jsxAttributes = (opening) => {
  const attrs = {}
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name)) {
      const init = prop.initializer
      attrs[prop.name.text] = !init
        ? true
        : ts.isStringLiteral(init)
          ? init.text
          : init.expression
            ? { expr: init.expression }
            : true
    }
  }

  return attrs
}

const hasTextChild = (node) => {
  const element = node.parent
  if (!element || !ts.isJsxElement(element)) return false

  return element.children.some(
    (child) =>
      (ts.isJsxText(child) && child.text.trim().length > 0) ||
      (ts.isJsxExpression(child) && Boolean(child.expression))
  )
}

/** How a script could find this element today without a public API. */
const selectorFor = (tag, attrs, node) => {
  const role = typeof attrs.role === 'string' ? attrs.role : tag === 'button' ? 'button' : undefined
  const named = Boolean(attrs['aria-label'] || attrs['aria-labelledby'] || hasTextChild(node))
  if (attrs['data-beacon-action']) return 'data-beacon-action'
  if (attrs.id && typeof attrs.id === 'string') return `#${attrs.id}`
  if (role && named) return `role=${role}+name`
  if (attrs.className) return 'class-only'

  return 'none'
}

const describeOpening = (opening, sf) => {
  const tag = opening.tagName.getText(sf)
  const attrs = jsxAttributes(opening)
  const cls = typeof attrs.className === 'string' ? `.${attrs.className.split(' ')[0]}` : ''

  return { tag, attrs, label: `<${tag}${cls}${attrs.role ? ` role=${String(attrs.role)}` : ''}>` }
}

/**
 * Scan one file. Each record is one place where input enters the UI.
 * kind: dom-handler | dom-binding | handler-object | listener | timer | navigation | clipboard |
 *       observer | channel | native-link | component-prop
 */
export const scanFile = (file, pkg, text = readFileSync(file, 'utf8')) => {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const rel = file
    .split('\\')
    .join('/')
    .replace(/^.*?\/(packages\/)/, '$1')
  const records = []
  const at = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const push = (node, record) => records.push({ pkg, file: rel, line: at(node), ...record })

  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const { tag, attrs, label } = describeOpening(node, sf)
      const intrinsic = /^[a-z]/.test(tag)
      const binderOf = (expr) =>
        ts.isIdentifier(expr) ? initializerCallee(expr, sf) : spreadCallee(expr)
      // Binder spreads carry data-beacon-action, a stable selector for the element.
      const bound = node.attributes.properties.some(
        (prop) => ts.isJsxSpreadAttribute(prop) && binderOf(prop.expression) === BINDERS[0]
      )
      if (bound) attrs['data-beacon-action'] = true
      for (const prop of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(prop) && intrinsic) {
          const expr = prop.expression
          const binder = binderOf(expr)
          push(prop, {
            kind: 'dom-binding',
            event: '...spread',
            element: label,
            handler: accessText(expr, sf),
            calls: binder ? [binder] : ['<unknown>'],
            selector: selectorFor(tag, attrs, node)
          })
        }
        if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name)) continue
        const name = prop.name.text
        if (!/^on[A-Z]/.test(name)) continue
        const expr = prop.initializer && prop.initializer.expression
        const fn = expr ? resolveFunction(expr, sf) : undefined
        push(prop, {
          kind: intrinsic ? 'dom-handler' : 'component-prop',
          event: name,
          element: label,
          handler: expr ? accessText(expr, sf).slice(0, 120) : '',
          calls: fn ? callsIn(fn) : expr ? [`<ref ${accessText(expr, sf)}>`] : [],
          selector: intrinsic ? selectorFor(tag, attrs, node) : undefined
        })
      }
      if (intrinsic && tag === 'a' && attrs.href) {
        push(node, {
          kind: 'native-link',
          event: 'href',
          element: label,
          handler: '',
          calls: [],
          bound,
          selector: selectorFor(tag, attrs, node)
        })
      }
    }

    // Handler objects returned for spreading, e.g. `{ onMouseDown: handleMouseDown }`.
    // Objects returned from a function are spread onto elements; other objects only wire props.
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      /^on[A-Z]/.test(node.name.text) &&
      ts.isObjectLiteralExpression(node.parent)
    ) {
      const fn = resolveFunction(node.initializer, sf)
      push(node, {
        kind: isReturned(node.parent) ? 'handler-object' : 'component-prop',
        event: node.name.text,
        element: '',
        handler: accessText(node.initializer, sf).slice(0, 120),
        calls: fn ? callsIn(fn) : []
      })
    }

    if (ts.isCallExpression(node)) {
      const callee = calleeName(node.expression)
      const target = ts.isPropertyAccessExpression(node.expression)
        ? accessText(node.expression.expression, sf)
        : ''
      if (callee === 'addEventListener') {
        const [eventArg, handlerArg] = node.arguments
        const event = eventArg && ts.isStringLiteral(eventArg) ? eventArg.text : '<dynamic>'
        const fn = handlerArg ? resolveFunction(handlerArg, sf) : undefined
        push(node, {
          kind: 'listener',
          event,
          element: target,
          handler: handlerArg ? accessText(handlerArg, sf).slice(0, 120) : '',
          calls: fn ? callsIn(fn) : [],
          userInput: INPUT_EVENT.test(event)
        })
      } else if (callee === 'setTimeout' || callee === 'setInterval') {
        push(node, {
          kind: 'timer',
          event: callee,
          element: '',
          handler: accessText(node.arguments[0] ?? node, sf).slice(0, 120),
          calls: node.arguments[0] ? callsIn(node.arguments[0]) : []
        })
      } else if (callee === 'open' && /\bwindow|windowRef\b/.test(target)) {
        push(node, {
          kind: 'navigation',
          event: 'window.open',
          element: '',
          handler: '',
          calls: []
        })
      } else if (callee === 'writeText' && /clipboard/.test(target)) {
        push(node, { kind: 'clipboard', event: 'writeText', element: '', handler: '', calls: [] })
      } else if (
        callee === 'dispatchEvent' &&
        node.arguments[0] &&
        /new MouseEvent\('click'/.test(accessText(node.arguments[0], sf))
      ) {
        push(node, {
          kind: 'navigation',
          event: 'synthetic anchor click',
          element: target,
          handler: '',
          calls: []
        })
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left)
    ) {
      const left = accessText(node.left, sf)
      if (/location\.href$/.test(left)) {
        push(node, { kind: 'navigation', event: left, element: '', handler: '', calls: [] })
      } else if (/\.onmessage$/.test(left) && node.right.kind !== ts.SyntaxKind.NullKeyword) {
        push(node, { kind: 'listener', event: 'message', element: left, handler: '', calls: [] })
      }
    }
    if (ts.isNewExpression(node)) {
      const callee = calleeName(node.expression)
      if (callee === 'MutationObserver')
        push(node, { kind: 'observer', event: 'mutation', element: '', handler: '', calls: [] })
      if (callee === 'BroadcastChannel')
        push(node, {
          kind: 'channel',
          event: 'BroadcastChannel',
          element: '',
          handler: '',
          calls: []
        })
    }
    ts.forEachChild(node, visit)
  }

  const initializerCallee = (id, file) => {
    let found
    const find = (node) => {
      if (
        !found &&
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === id.text &&
        node.initializer &&
        ts.isCallExpression(node.initializer)
      ) {
        found = calleeName(node.initializer.expression)
      }
      ts.forEachChild(node, find)
    }
    find(file)

    return found
  }
  const spreadCallee = (expr) => {
    if (ts.isCallExpression(expr)) return calleeName(expr.expression)
    if (ts.isConditionalExpression(expr)) return spreadCallee(expr.whenTrue)

    return undefined
  }

  visit(sf)

  return records
}

export const scan = (files = sourceFiles()) => files.flatMap(({ file, pkg }) => scanFile(file, pkg))

/** A handler only dispatches when every call it makes is the dispatcher or a neutral helper. */
export const isDispatchOnly = (record) =>
  record.calls.includes(DISPATCH) && record.calls.every((call) => NEUTRAL_CALLS.has(call))

// A handler with no calls can only write local bookkeeping (refs), never React state.
const isNeutral = (record) => record.calls.every((call) => NEUTRAL_CALLS.has(call))

/**
 * Records that let a person change UI state without going through the dispatcher.
 * Only UI packages are checked; other packages are inventoried but not enforced.
 */
export const violations = (records) =>
  records.filter((record) => {
    if (!UI_PACKAGES.includes(record.pkg)) return false
    switch (record.kind) {
      case 'dom-handler':
        if (PRESENTATION_EVENTS.has(record.event)) return false

        return !(isDispatchOnly(record) || isNeutral(record))
      case 'dom-binding':
        return !record.calls.every((call) => BINDERS.includes(call))
      case 'handler-object':
        return !(isDispatchOnly(record) || isNeutral(record))
      case 'listener':
        return Boolean(record.userInput) && !(isDispatchOnly(record) || isNeutral(record))
      case 'native-link':
        return !record.bound
      default:
        return false
    }
  })

/**
 * Human input points that can change state: what a person clicks, types, drags or follows.
 * Handlers that only stop propagation or update refs are left out.
 */
export const humanInputs = (records) =>
  records.filter((record) => {
    switch (record.kind) {
      case 'dom-handler':
        return (
          !PRESENTATION_EVENTS.has(record.event) && !(isNeutral(record) && !isDispatchOnly(record))
        )
      case 'dom-binding':
      case 'native-link':
        return true
      case 'listener':
        return Boolean(record.userInput) && !(isNeutral(record) && !isDispatchOnly(record))
      default:
        return false
    }
  })

/** Input points that go through the dispatcher. */
export const dispatchedInputs = (records) =>
  humanInputs(records).filter((record) =>
    record.kind === 'native-link'
      ? Boolean(record.bound)
      : record.kind === 'dom-binding'
        ? record.calls.every((call) => BINDERS.includes(call))
        : isDispatchOnly(record)
  )

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const argv = process.argv.slice(2)
  const rootIndex = argv.indexOf('--root')
  const scanRoot = rootIndex >= 0 ? resolve(argv[rootIndex + 1]) : root
  const records = scan(sourceFiles(join(scanRoot, 'packages')))
  const args = new Set(argv)
  if (args.has('--json')) {
    process.stdout.write(`${JSON.stringify(records, null, 2)}\n`)
  } else if (args.has('--check')) {
    const bad = violations(records)
    for (const record of bad) {
      console.error(
        `${record.file}:${record.line} ${record.event} on ${record.element || record.kind} calls ` +
          `${record.calls.join(', ') || 'nothing resolvable'}; route it through ${DISPATCH}()`
      )
    }
    const inputs = humanInputs(records).filter((r) => UI_PACKAGES.includes(r.pkg))
    const dispatched = dispatchedInputs(records).filter((r) => UI_PACKAGES.includes(r.pkg))
    console.log(`${dispatched.length}/${inputs.length} UI input handlers dispatch an action`)
    process.exitCode = bad.length ? 1 : 0
  } else {
    for (const r of records) {
      console.log(
        [
          `${r.file}:${r.line}`,
          r.kind,
          r.event,
          r.element,
          r.selector ?? '',
          r.calls.join(',')
        ].join('\t')
      )
    }
  }
}
