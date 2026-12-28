const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');

function setup(t, finePointer = true) {
  const { window } = new JSDOM('<div></div>', { runScripts: 'outside-only' });
  t.after(() => window.close());
  const container = window.document.querySelector('div');
  const frames = [];
  let zoom = 3;
  window.matchMedia = () => ({ matches: finePointer });
  window.requestAnimationFrame = cb => frames.push(cb);
  window.eval(readFileSync(require.resolve('../public/js/map.js'), 'utf8'));
  window.enableTrackpadPinch({
    options: { zoomSnap: 0.125 },
    getContainer: () => container,
    getZoom: () => zoom, getMinZoom: () => 0, getMaxZoom: () => 18,
    mouseEventToContainerPoint: e => [e.clientX, e.clientY],
    setZoomAround(anchor, next, options) {
      assert.deepEqual(anchor, [150, 100]);
      assert.equal(options.animate, false);
      zoom = next;
    }
  });
  const point = { clientX: 150, clientY: 100 };
  return {
    wheel: (deltaY, ctrlKey = true, deltaMode = 0) => container.dispatchEvent(
      new window.WheelEvent('wheel', { ...point, cancelable: true, deltaY, ctrlKey, deltaMode })),
    gesture: (type, scale) => container.dispatchEvent(
      Object.assign(new window.Event('gesture' + type, { cancelable: true }), point, { scale })),
    tick() {
      assert.ok(frames.length <= 1);
      frames.shift()?.();
      return zoom;
    }
  };
}

test('small trackpad deltas accumulate across frames, reverse and respect zoom limits', t => {
  const { wheel, tick } = setup(t);
  assert.equal(wheel(-24, false), true);
  assert.equal(wheel(-1, true, 1), true);
  assert.equal(tick(), 3);
  for (let i = 0; i < 24; i++) {
    assert.equal(wheel(-1), false);
    tick();
  }
  assert.equal(tick(), 4);
  for (let i = 0; i < 24; i++) wheel(1);
  assert.equal(tick(), 3);
  wheel(-1000);
  assert.equal(tick(), 18);
  wheel(1000);
  assert.equal(tick(), 0);
});

test('Safari cumulative scale is applied once and leaves touchscreen zoom alone', t => {
  const { gesture, tick, wheel } = setup(t);
  assert.equal(gesture('start', 1), false);
  gesture('change', 1.5);
  tick();
  wheel(-24);
  gesture('change', 2);
  assert.equal(tick(), 6);
  gesture('change', 1);
  gesture('end', 1);
  assert.equal(tick(), 3);
  const touch = setup(t, false);
  assert.equal(touch.gesture('start', 1), true);
  assert.equal(touch.gesture('change', 2), true);
  assert.equal(touch.tick(), 3);
});
