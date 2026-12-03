import { div } from 'gpui-kit';
import { shared, setShared, settings, window } from 'herdr';

const MESSAGE_HEIGHT_KEY = "agent-workbench.commit-message-height";
export const MESSAGE_SIZE = { min: 32, max: 400, handle: 6, padding: 8, gap: 8, actions: 28, tree: 72 };

// Methods keep GitUi as their receiver; native input and drag state stay view-owned.
export const commitMessage = {
  commitMessageLimit() {
    const overhead=MESSAGE_SIZE.handle+2*MESSAGE_SIZE.padding+MESSAGE_SIZE.gap+(this.messageFooterHeight??MESSAGE_SIZE.actions)+MESSAGE_SIZE.tree;
    return Math.max(MESSAGE_SIZE.min,Math.min(MESSAGE_SIZE.max,(this.messageAreaHeight??Infinity)-overhead));
  },

  commitMessageHeight() {
    const saved=shared(MESSAGE_HEIGHT_KEY),preferred=this.messageSizeDrag?.height??(Number.isFinite(saved)?saved:MESSAGE_SIZE.min);
    return Math.max(MESSAGE_SIZE.min,Math.min(this.commitMessageLimit(),preferred));
  },

  messageFits() {
    const minimum = MESSAGE_SIZE.min + MESSAGE_SIZE.handle + 2 * MESSAGE_SIZE.padding + MESSAGE_SIZE.gap
      + (this.messageFooterHeight ?? MESSAGE_SIZE.actions) + MESSAGE_SIZE.tree;
    return (this.messageAreaHeight ?? Infinity) >= minimum;
  },

  measureMessageArea(size,cx) {
    const zoom=Number(settings().zoom)||1,height=size.height/zoom,width=size.width/zoom;
    if(Math.abs(height-(this.messageAreaHeight??-1))<0.5&&Math.abs(width-(this.messageAreaWidth??-1))<0.5)return;
    this.messageAreaHeight=height;this.messageAreaWidth=width;this.messageSizeDrag=null;
    if(!this.messageFits())this.textarea?.blur?.();
    cx.notify();
  },

  startMessageResize(event,cx) {
    if (!this.messageFits()) return;
    const height=this.commitMessageHeight();
    this.messageSizeDrag={y:event.position.y,start:height,height,zoom:Number(settings().zoom)||1,project:shared("agent-workbench.project")};
    this.treeFocus.focus();cx.stop_propagation();cx.notify();
  },

  moveMessageResize(event,cx) {
    const drag=this.messageSizeDrag;if(!drag)return;
    if(event.pressed_button!=="left"||drag.zoom!==(Number(settings().zoom)||1)||drag.project!==shared("agent-workbench.project")||window()?.active===false){
      this.messageSizeDrag=null;cx.notify();return;
    }
    const height=Math.max(MESSAGE_SIZE.min,Math.min(this.commitMessageLimit(),drag.start+(drag.y-event.position.y)/drag.zoom));
    if(drag.height!==height){drag.height=height;cx.notify();}
  },

  finishMessageResize(event,cx) {
    this.moveMessageResize({...event,pressed_button:"left"},cx);
    const drag=this.messageSizeDrag;if(!drag)return;
    this.messageSizeDrag=null;
    if(Math.abs(drag.height-drag.start)>=0.5)setShared(MESSAGE_HEIGHT_KEY,Math.round(drag.height));
    cx.notify();
  },

  messageResizeHandle(t) {
    return div().id("commit-message-resize").h(MESSAGE_SIZE.handle).w_full().flex_none().flex().items_center().cursor_row_resize()
      .tooltip("Drag up to enlarge the commit message; drag down to shrink")
      .bg(this.messageSizeDrag?t.hover:t.background).hover(s=>s.bg(t.hover))
      .on_mouse_down("left",(event,cx)=>this.startMessageResize(event,cx))
      .child(div().h(1).w_full().bg(this.messageSizeDrag?t.muted:t.border));
  },
};
