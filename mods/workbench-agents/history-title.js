import {InputState} from 'gpui-base';
import {checking} from 'herdr';

export class HistoryTitleEditor {
  constructor(history) {
    this.history=history;
    this.input=InputState.new({placeholder:'Conversation name'});
    this.input.on('submit',(_event,cx)=>this.submit(cx));
    this.input.on('blur',(_event,cx)=>this.cancel(cx));
  }
  begin(cx) {
    const {epoch,connection}=this.history.state;
    if(!connection?.sessionID || !connection.rename || this.edit)return;
    this.hovered=false;
    this.edit={epoch,previous:connection.title};
    const text=connection.title || '';
    this.input.set_value(text);this.input.focus();
    this.input.set_selected_range({start:0,end:text.length});cx.notify();
  }
  cancel(cx) {
    if(!this.edit)return;
    this.edit=null;this.input.blur();cx.notify();
  }
  submit(cx) {
    const edit=this.edit;
    if(checking() || !edit || edit.saving)return;
    const name=this.input.value();
    edit.saving=true;edit.error=null;
    cx.spawn(async cx=>{
      try {
        await this.history.rename(edit.epoch,edit.previous,name);
        if(this.edit===edit)this.cancel(cx);
      }catch(error){
        if(this.edit===edit){edit.saving=false;edit.error=String(error.message||error);cx.notify();}
      }
    });
  }
  close(){this.edit=null;this.input.release();}
}
