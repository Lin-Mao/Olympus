const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createKeepAwake } = require('../src/main/keep-awake');

function setup(battery = false) {
  const powerMonitor = new EventEmitter();
  powerMonitor.isOnBatteryPower = () => battery;
  const active = new Set(), changes = [], errors = [];
  let next = 0;
  const powerSaveBlocker = {
    start(type) {
      assert.equal(type, 'prevent-app-suspension');
      active.add(next);
      return next++;
    },
    isStarted: id => active.has(id),
    stop: id => assert.ok(active.delete(id)),
  };
  const awake = createKeepAwake({
    powerMonitor, powerSaveBlocker, changed: mode => changes.push(mode), problem: text => errors.push(text),
  });
  return { awake, active, powerMonitor, powerSaveBlocker, changes, errors };
}

test('Keep Awake holds one idle-sleep assertion, pauses on battery and respects turning off while paused', () => {
  const { awake, active, powerMonitor, changes } = setup();
  assert.equal(awake.mode(), 'off');
  powerMonitor.emit('on-ac');
  assert.equal(active.size, 0);
  awake.toggle();
  powerMonitor.emit('on-ac');
  powerMonitor.emit('lock-screen');
  assert.deepEqual([...active], [0]);
  powerMonitor.emit('on-battery');
  assert.equal(active.size, 0);
  assert.equal(awake.mode(), 'paused');
  powerMonitor.emit('on-ac');
  assert.deepEqual([...active], [1]);
  powerMonitor.emit('on-battery');
  awake.toggle();
  powerMonitor.emit('on-ac');
  assert.equal(active.size, 0);
  assert.deepEqual(changes, ['active', 'paused', 'active', 'paused', 'off']);
});

test('enabling on battery waits for AC, resume checks the actual power source and restores lost assertions', () => {
  const { awake, active, powerMonitor } = setup(true);
  awake.toggle();
  assert.equal(awake.mode(), 'paused');
  assert.equal(active.size, 0);
  powerMonitor.isOnBatteryPower = () => false;
  powerMonitor.emit('resume');
  assert.deepEqual([...active], [0]);
  active.clear();
  powerMonitor.emit('resume');
  assert.deepEqual([...active], [1]);
  powerMonitor.isOnBatteryPower = () => true;
  powerMonitor.emit('resume');
  assert.equal(active.size, 0);
  assert.equal(awake.mode(), 'paused');
});

test('switching off and quitting release the assertion and leave other owners alone', () => {
  const { awake, active, powerMonitor } = setup();
  active.add(99);
  awake.toggle();
  awake.toggle();
  assert.deepEqual([...active], [99]);
  awake.toggle();
  awake.dispose();
  assert.deepEqual([...active], [99]);
  assert.deepEqual(powerMonitor.eventNames(), []);
  assert.equal(awake.mode(), 'off');
});

test('a failed request reports an error and does not show an active cup', () => {
  const { awake, powerSaveBlocker, errors, changes } = setup();
  powerSaveBlocker.start = () => { throw new Error('unavailable'); };
  awake.toggle();
  assert.equal(awake.mode(), 'off');
  assert.deepEqual(changes, ['off']);
  assert.match(errors[0], /unavailable/);
});
