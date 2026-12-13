// One switch per app launch. The requested state survives a window closing or
// a change to battery power. Only the main process owns the sleep assertion.
function createKeepAwake({ powerMonitor, powerSaveBlocker, changed, problem }) {
  let enabled = false;
  let id = null;
  const mode = () => !enabled ? 'off' : id === null ? 'paused' : 'active';

  function sync(onBattery) {
    if (enabled && !onBattery) {
      if (id !== null && powerSaveBlocker.isStarted(id)) return;
      try {
        // Prevent idle sleep without keeping the display lit or changing the lock screen.
        id = powerSaveBlocker.start('prevent-app-suspension');
      } catch (err) {
        enabled = false;
        id = null;
        problem('Could not keep this Mac awake. ' + err.message);
      }
    } else if (id !== null) {
      powerSaveBlocker.stop(id);
      id = null;
    }
    changed(mode());
  }

  const battery = () => { if (enabled) sync(true); };
  const ac = () => { if (enabled) sync(false); };
  const resume = () => { if (enabled) sync(powerMonitor.isOnBatteryPower()); };
  powerMonitor.on('on-battery', battery);
  powerMonitor.on('on-ac', ac);
  powerMonitor.on('resume', resume);

  return {
    mode,
    toggle() {
      const onBattery = !enabled && powerMonitor.isOnBatteryPower();
      enabled = !enabled;
      sync(onBattery);
    },
    dispose() {
      powerMonitor.off('on-battery', battery);
      powerMonitor.off('on-ac', ac);
      powerMonitor.off('resume', resume);
      if (id !== null) powerSaveBlocker.stop(id);
      id = null;
      enabled = false;
    },
  };
}

module.exports = { createKeepAwake };
