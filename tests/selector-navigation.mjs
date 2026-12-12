// Run with: node tests/selector-navigation.mjs
// Exercise the production handler with real cancelable keyboard events.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';

const source = readFileSync(new URL('../src/components/time-tracker-table.tsx', import.meta.url), 'utf8');
const file = ts.createSourceFile('table.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handlerSource;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'handleKeyDown' &&
      node.initializer?.getText(file).includes('keyboardNavigationData')) {
    handlerSource = node.initializer.getText(file);
  }
  ts.forEachChild(node, visit);
}
visit(file);
assert.ok(handlerSource, 'Find the table navigation handler');
const script = ts.transpile(`const handler = ${handlerSource}; handler;`);
const dom = new JSDOM('<!doctype html><input>');
const { window } = dom;
window.matchMedia = () => ({ matches: false });
const state = {
  window, document: window.document, HTMLElement: window.HTMLElement, localStorage: { getItem: () => null },
  deepLogFrontendHost: () => ({}),
  searchBulkOpen: false, bulkHistoryOpen: false, isEditingCell: false,
  isProjectSelectorOpen: false, isTagSelectorOpen: false, isTimeEditorOpen: false,
  isActionsMenuOpen: false, isFullscreen: false, selectedRows: new Set(),
  selectedCell: { rowIndex: 1, cellIndex: 1 },
  timeEntriesRef: { current: [] },
  keyboardNavigationData: { currentEntriesLength: 4, maxCellIndex: 5 },
  awaitingPinnedNumberRef: { current: false },
  deleteDialogOpen: false, splitDialogOpen: false, combineDialogOpen: false,
  multiSelectMenuOpen: false, deleteDialogOpenRef: { current: false },
  splitDialogOpenRef: { current: false }, combineDialogOpenRef: { current: false },
  setSelectedCell: cell => { state.selectedCell = { ...cell }; },
};
const handler = vm.runInNewContext(script, state);
window.document.addEventListener('keydown', handler);
const press = (key, options = {}, target = window.document.body) => {
  const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
};
try {
  for (const [key, cell] of [
    ['ArrowDown', { rowIndex: 2, cellIndex: 1 }],
    ['ArrowDown', { rowIndex: 3, cellIndex: 1 }],
    ['ArrowDown', { rowIndex: 3, cellIndex: 1 }], // Last row still consumes the key.
    ['ArrowUp', { rowIndex: 2, cellIndex: 1 }],
    ['ArrowLeft', { rowIndex: 2, cellIndex: 0 }],
    ['ArrowRight', { rowIndex: 2, cellIndex: 1 }],
  ]) {
    assert.equal(press(key, { repeat: true }).defaultPrevented, true, `${key} blocks browser scrolling`);
    assert.deepEqual(state.selectedCell, cell);
  }
  state.selectedCell = null;
  assert.equal(press('ArrowDown', { repeat: true }).defaultPrevented, true);
  assert.deepEqual(state.selectedCell, { rowIndex: 0, cellIndex: -1 });
  assert.equal(press('ArrowUp', { repeat: true }).defaultPrevented, true);
  assert.deepEqual(state.selectedCell, { rowIndex: 0, cellIndex: -1 });
  assert.equal(press('ArrowDown').defaultPrevented, true);
  assert.equal(state.selectedCell.rowIndex, 1, 'Initial key press still moves the selector');

  const selected = state.selectedCell;
  const input = window.document.querySelector('input');
  input.focus();
  assert.equal(press('ArrowDown', { repeat: true }, input).defaultPrevented, false);
  assert.equal(state.selectedCell, selected, 'Text inputs retain their arrows');
  input.blur();
  for (const markup of ['<button>Toolbar</button>', '<div role="dialog"><button>Confirm</button></div>']) {
    const container = window.document.createElement('div');
    container.innerHTML = markup;
    window.document.body.append(container);
    const button = container.querySelector('button');
    button.focus();
    assert.equal(press('ArrowDown', { repeat: true }, button).defaultPrevented, false);
    assert.equal(state.selectedCell, selected, 'Toolbar controls and dialogs keep native navigation');
    container.remove();
  }
  for (const flag of ['isEditingCell', 'isProjectSelectorOpen', 'isTagSelectorOpen', 'isTimeEditorOpen', 'isActionsMenuOpen', 'deleteDialogOpen']) {
    state[flag] = true;
    assert.equal(press('ArrowDown', { repeat: true }).defaultPrevented, false, flag);
    assert.equal(state.selectedCell, selected);
    state[flag] = false;
  }
  for (const key of ['d', 's', 'Enter']) {
    assert.equal(press(key, { repeat: true }).defaultPrevented, false, 'Action repeats stay suppressed');
    assert.equal(state.selectedCell, selected);
  }
  console.log('PASS: Held arrows move the selector and prevent native scrolling, including at row boundaries; inputs, editors, dialogs and action repeat protection are preserved.');
} finally {
  dom.window.close();
}
