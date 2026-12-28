// GENERATED from ui/tab-motion.js; run scripts/sync-workbench-ui.py.
// One retained native spring renderer for horizontal tabs, vertical agent rows
// and the Agents column's blocks (`resize`: their height settles too).
import { h_flex } from 'gpui-base';
import { TAB_MOTION } from './tab-drag.js';

export function tabMotion({id,left,top,width,height,held=false,fill=false,resize=false,topTransition,child}) {
  const policy=held?TAB_MOTION.follow:TAB_MOTION.settle;
  return h_flex().id(id).absolute().left(left).top(top).h(height)
    .spring('left',policy).opacity(1)
    .when(Boolean(topTransition),e=>e.transition('top',topTransition))
    .when(!topTransition,e=>e.spring('top',policy))
    .when(resize,e=>e.spring('height',TAB_MOTION.settle))
    .when(Number.isFinite(width),e=>e.w(width).spring('width',TAB_MOTION.settle))
    .when(fill,e=>e.w_full())
    .child(child);
}
