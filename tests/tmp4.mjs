import * as P from '../src/timebarPointer.js';

function harness(over = {}) {
  const log = [];
  const events = { fire: (n, e) => log.push(['fire', n, e]), privateFire: n => log.push(['private', n]) };
  const legacyEvents = { trigger: (...a) => { log.push(['legacy', ...a]); return over.legacyReturn ? over.legacyReturn(a[0]) : false; } };
  const model = {
    inMainBarOrHistogram: (x, y) => log.push(['inMain', x, y]) && true,
    findRange: (x, y) => { log.push(['findRange', x, y]); return { t1: 100, t2: 200 }; },
    limitInnerRange: (t1, t2, c) => { log.push(['limit', t1, t2, c]); return { t1: t1 - 1, t2: t2 + 1 }; },
    xtot: x => x * 10,
    ttox: t => t / 10,
    getInnerRange: () => ({ t1: 1000, t2: 2000 }),
    setInner: (t1, t2, c) => log.push(['setInner', t1, t2, c]),
    triggerTimeBarChanged: t => log.push(['changed', t]),
  };
  const controller = {
    getPointerEventInfo: e => ({ type: 'bar', index: 1, value: 2, tooltipX: e.x, tooltipY: e.y, rangeStart: 3, rangeEnd: 4, groupIndex: 5, groupValues: [6] }),
    getActiveDragger: () => over.dragger,
    createDragger: e => log.push(['createDragger', e.id]),
    stopDrag: () => log.push(['stopDrag']),
    doClickAction: id => log.push(['click', id]),
    getConfig: () => ({ options: { sliders: over.sliders || 'fixed', showExtend: false, showPlay: true }, doubleClickZoomTime: 500, doubleClickZoomTimeFree: 250, playingExtend: over.playingExtend === undefined ? false : over.playingExtend }),
    animateInnerTo: (t1, t2, o) => log.push(['animateInnerTo', t1, t2, o]),
    drawButtonHighlight: () => log.push(['buttonHighlight']),
    highlightAt: (x, y) => log.push(['highlightAt', x, y]),
    clearHighlight: () => log.push(['clearHighlight']),
    setCursorByType: t => log.push(['cursor', t]),
    triggerHover: (id, e) => log.push(['hover', id]),
    isPlaying: () => !!over.playing,
    play: o => log.push(['play', o]),
    pause: () => log.push(['pause']),
    midSlidersTime: () => 12345,
    zoomOnTimeSlot: (...a) => log.push(['zoom', ...a]),
  };
  return { log, ctx: { events, legacyEvents, model, controller } };
}
const pe = (o = {}) => ({ x: 10, y: 20, button: 0, pointerType: 'mouse', isPrimary: true, modifierKeys: {}, dragging: { started: false }, id: '_tbplay', ...o });

{ const h = harness(); P.handleClick(pe(), h.ctx); console.log('click', h.log); }
{ const h = harness({ dragger: {} }); P.handleClick(pe({ dragging: { started: true } }), h.ctx); console.log('click swallowed', h.log); }
{ const h = harness(); console.log('ctxmenu ret', P.handleContextMenu(pe(), h.ctx), h.log.map(l=>l[0])); }
{ const h = harness(); P.handleDoubleClick(pe(), h.ctx); console.log('dblclick', h.log); }
{ const h = harness({ sliders: 'free' }); P.handleDoubleClick(pe(), h.ctx); console.log('dblclick free', h.log.filter(l=>l[0]==='animateInnerTo')); }
{ const h = harness({ dragger: { dragMove: e => h.log.push(['dragMove', e.x]) } }); P.handleDragMove(pe(), h.ctx); P.handleDragEnd(pe(), h.ctx); P.handleDragStart(pe({ id: '_tbLeft' }), h.ctx); console.log('drag', h.log); }
console.log('extent', P.pointerPairXExtent([{x:9},{x:3}]), P.pointerPairXExtent([{x:3},{x:9}]));
{ const h = harness(); const z = P.createGestureZoom({ pointers: [{x:10},{x:20}] }, h.ctx); z.change({ pointers: [{x:5},{x:25}] }); console.log('gesture pinch', h.log); }
{ const h = harness({ sliders: 'free' }); const z = P.createGestureZoom({ pointers: [{x:10},{x:20}] }, h.ctx); z.change({ pointers: [{x:12},{x:24}] }); console.log('gesture free', h.log); }
{ const h = harness(); P.handleGestureStart({ pointers: [{x:10},{x:20}] }, h.ctx); P.handleGestureChange({ pointers: [{x:5},{x:25}] }); P.handleGestureEnd(); P.handleGestureChange({ pointers: [{x:0},{x:40}] }); console.log('gesture lifecycle', h.log); }
{ const h = harness(); P.handleKeyDown({ keyCode: 32, modifierKeys: { consistentCtrl: false, shift: false } }, h.ctx); console.log('space', h.log); }
{ const h = harness({ playing: true }); P.handleKeyDown({ keyCode: 32, modifierKeys: { consistentCtrl: true, shift: false } }, h.ctx); console.log('ctrl space', h.log); }
{ const h = harness({ playingExtend: null }); P.handleKeyDown({ keyCode: 32, modifierKeys: {} }, h.ctx); console.log('playingExtend null', h.log); }
{ const h = harness(); P.handleKeyUp({ keyCode: 65, modifierKeys: {} }, h.ctx); console.log('keyup', h.log); }
{ const h = harness(); P.handlePointerDown(pe(), h.ctx); console.log('pd', h.log); }
{ const h = harness(); P.handlePointerDown(pe({ button: 2, pointerType: 'touch' }), h.ctx); console.log('pd right', h.log.map(l=>l[0])); }
{ const h = harness(); P.handlePointerDown(pe({ pointerType: 'touch' }), h.ctx); console.log('pd touch', h.log[1][1]); }
{ const h = harness(); P.handlePointerMove(pe(), h.ctx); console.log('pm', h.log); }
{ const h = harness(); h.ctx.model.inMainBarOrHistogram = () => false; P.handlePointerMove(pe(), h.ctx); console.log('pm outside', h.log.map(l=>l[0])); }
{ const h = harness(); P.handlePointerMove(pe({ isPrimary: false }), h.ctx); console.log('pm secondary', h.log.map(l=>l[0])); }
{ const h = harness(); P.handlePointerUp(pe(), h.ctx); console.log('pu', h.log.map(l=>l[1])); }
{ const h = harness(); let prevented = 0; P.handleWheel({ x: 10, y: 20, deltaX: 0, deltaY: -3, deltaMode: 0, modifierKeys: {}, wheelEvent: { preventDefault: () => prevented++ } }, h.ctx); console.log('wheel', h.log, 'prevented', prevented); }
{ const h = harness({ sliders: 'free' }); P.handleWheel({ x: 10, y: 20, deltaX: 0, deltaY: 3, deltaMode: 0, modifierKeys: {}, wheelEvent: { preventDefault(){} } }, h.ctx); console.log('wheel free', h.log.filter(l=>l[0]==='zoom')); }
{ const h = harness({ legacyReturn: n => n === 'mousewheel' }); P.handleWheel({ x: 10, y: 20, deltaX: 0, deltaY: 3, deltaMode: 0, modifierKeys: {}, wheelEvent: { preventDefault(){} } }, h.ctx); console.log('wheel legacy consumed', h.log.map(l=>l[0])); }
{ const h = harness(); P.handleWheel({ x: 10, y: 20, deltaX: 5, deltaY: 0, deltaMode: 0, modifierKeys: {}, wheelEvent: { preventDefault(){} } }, h.ctx); console.log('wheel horizontal', h.log.map(l=>l[0])); }
{
  const h = harness();
  const handlers = {};
  const src = { on: (n, fn) => { handlers[n] = fn; } };
  P.bindTimeBarInput(src, h.ctx);
  console.log('bound', Object.keys(handlers));
  handlers.contextmenu(pe());
  h.log.length = 0;
  handlers.click(pe());
  console.log('click after contextmenu', h.log.map(l=>l[0]));
  handlers.pointerdown(pe()); h.log.length = 0; handlers.click(pe());
  console.log('click after pointerdown rearm', h.log.map(l=>l[0]));
  h.log.length = 0; handlers.dragstart(pe({ isPrimary: false })); handlers.pointercancel();
  console.log('non-primary dragstart', h.log);
}
