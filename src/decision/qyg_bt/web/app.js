'use strict';
const $ = id => document.getElementById(id);
const tasks = {WAITING_INPUT:'等待比赛数据',WAITING_GAME:'等待比赛开始',WAITING_ROBOT:'等待有效血量数据',DEAD:'血量为0，等待存活状态',STOPPED:'比赛任务已停止',WAITING_GOAL:'等待目标配置',WAITING_NAV2:'等待导航就绪',WAITING_CANCEL:'等待上一目标结束',GO_CENTER:'正在前往中心点',AT_CENTER:'已到达中心目标',NAVIGATING:'正在执行导航任务',AT_GOAL:'已到达任务目标',VISION_WAIT_CANCEL:'视觉暂停：等待导航结束',VISION_HOLD:'发现目标，导航暂停',VISION_LOST_WAIT:'等待无目标确认',VISION_TIMEOUT:'视觉断流，保持暂停',WAITING_RECOVERY:'等待血量超过300',SUPPLY_NAV_FAILED:'补给导航失败，保持等待',NAV_FAILED:'导航未完成'};
const phases = ['未开始','准备阶段','十五秒自检','五秒倒计时','比赛中','结算中'];
const hints = {game_type:'4 = RMUL 3V3；5 = 步兵对抗',game_progress:'0 未开始 / 1 准备 / 2 自检 / 3 倒计时 / 4 比赛中 / 5 结算',stage_remain_time:'当前阶段剩余时间，单位秒',sync_time_stamp:'官方 NTP 同步 UNIX 时间；测试未提供时保留 0',current_hp:'当前血量',maximum_hp:'血量上限',shooter_barrel_cooling_value:'每秒热量冷却值',shooter_barrel_heat_limit:'热量上限，不是当前热量',chassis_power_limit:'底盘功率上限',bullet_speed_limit:'射击初速度上限',shooter_17mm_barrel_heat:'17mm 当前热量',shooter_42mm_barrel_heat:'42mm 当前热量',buffer_energy:'缓冲能量，J',projectile_allowance_17mm:'允许发弹量，不是弹仓实际余弹',damage_difference:'有符号：己方总伤害减对方总伤害',angle:'测速模块朝向，度，正北为 0',initial_speed:'实际发射初速度，m/s',launching_frequency:'射频，Hz',hit_position_x:'装甲检测面局部坐标，mm',hit_position_y:'装甲检测面局部坐标，mm',cooling_buff:'额外冷却直接值，不是百分比'};
let schema = {}, token = '', state = null;
function notice(text, error=false){$('notice').textContent=text;$('notice').className='notice'+(error?' error':'');}
function selected(){return $('messageType').value;}
function inputValue(name){const el=$('field-'+name);if(el.type==='checkbox')return el.checked;return el.value;}
function values(){return Object.fromEntries(Object.keys(schema[selected()].fields).map(name=>[name,inputValue(name)]));}
function setField(name,value){const el=$('field-'+name);if(el.type==='checkbox')el.checked=Boolean(value);else el.value=String(value);}
function renderFields(){
  const name=selected(), spec=schema[name], group=state.groups[name];
  $('fields').replaceChildren();$('helpers').replaceChildren();
  $('messageInfo').textContent=spec.command+' · qyg_interfaces/msg/'+name+'\n'+spec.topic;
  $('rate').value=group.rate_hz;$('countdown').disabled=name!=='GameStatus';
  $('countdown').checked=name==='GameStatus'&&group.countdown;
  $('sendLoop').disabled=spec.default_rate===0;
  for(const [field,kind] of Object.entries(spec.fields)){
    const div=document.createElement('div');div.className='field';
    const label=document.createElement('label');label.htmlFor='field-'+field;label.textContent=field;
    const input=document.createElement('input');input.id='field-'+field;
    if(kind==='boolean'){input.type='checkbox';input.checked=Boolean(group.values[field]);}
    else {input.type=(kind==='uint64'||kind==='int64')?'text':'number';input.value=String(group.values[field]);input.step=(kind==='float'||kind==='double')?'any':'1';}
    const small=document.createElement('small');small.textContent=kind+(hints[field]?' · '+hints[field]:'');
    div.append(label,input,small);$('fields').append(div);
  }
  $('constantInfo').textContent=Object.entries(spec.constants).map(([k,v])=>k+'='+v).join(' · ') || '所有字段完整发送；未手动填写的零值不代表真实裁判状态。';
  if(name==='RfidStatus'){
    for(const [bit,label] of [[0,'己方补给区'],[11,'R 高地'],[12,'B 高地'],[13,'中央控制区']]){
      const wrap=document.createElement('label'), check=document.createElement('input');check.type='checkbox';
      check.checked=Boolean((Number(inputValue('rfid_status'))>>>bit)&1);
      $('field-rfid_status').addEventListener('input',()=>{check.checked=Boolean((Number(inputValue('rfid_status'))>>>bit)&1);});
      check.onchange=()=>{let value=Number(inputValue('rfid_status'))>>>0;value=check.checked?(value|(1<<bit)):(value&~(1<<bit));setField('rfid_status',value>>>0);};
      wrap.append(check,document.createTextNode(label));$('helpers').append(wrap);
    }
  }
  if(name==='FieldEvent'){
    for(const [shift,label,count] of [[16,'R 激活',4],[18,'R 控制',3],[20,'B 激活',4],[22,'B 控制',3],[24,'中央激活',4],[26,'中央控制',3]]){
      const wrap=document.createElement('label'),select=document.createElement('select');
      const labels=count===4?['无','己方','对方','双方']:['中立','己方','对方'];
      labels.forEach((text,i)=>select.add(new Option(text,String(i))));
      select.value=String((Number(inputValue('event_data_2'))>>>shift)&3);
      $('field-event_data_2').addEventListener('input',()=>{select.value=String((Number(inputValue('event_data_2'))>>>shift)&3);});
      select.onchange=()=>setField('event_data_2',((Number(inputValue('event_data_2'))&~(3<<shift))|(Number(select.value)<<shift))>>>0);
      wrap.append(document.createTextNode(label),select);$('helpers').append(wrap);
    }
  }
}
async function request(body){
  const response=await fetch('/api/publish',{method:'POST',headers:{'Content-Type':'application/json','X-QYG-Token':token},body:JSON.stringify(body)});
  const result=await response.json();if(!response.ok||!result.ok)throw Error(result.error||'发送失败');
}
async function publish(operation){
  const body={operation,message:selected()};
  if(operation!=='stop')Object.assign(body,{values:values(),rate_hz:Number($('rate').value),countdown:$('countdown').checked});
  await request(body);notice('ROS 后端已执行操作，请同时查看决策实际反馈。');await refresh();
}
async function quick(phase){
  const data={...state.groups.GameStatus.values,game_type:4,game_progress:phase,stage_remain_time:phase===1?180:phase===4?300:0};
  await request({operation:'start',message:'GameStatus',values:data,rate_hz:1,countdown:phase===4});
  $('messageType').value='GameStatus';await refresh();renderFields();
  notice('已周期发送 '+phases[phase]+' 状态。界面只注入输入，任务由行为树选择。');
}
async function vision(state){
  await request({operation:'vision',state});await refresh();
  notice(state==='stop'?'已停止视觉测试发送；这与持续发送 false 不同。':'已周期发送目标参考'+(state==='valid'?'有效':'无效')+'，请确认决策使用测试话题。');
}
function display(data){
  $('connection').textContent=data.ros_ok?'本地 ROS 后端在线':'ROS 后端离线';$('connection').className='badge '+(data.ros_ok?'online':'offline');
  const f=data.feedback, fresh=f&&data.feedback_age_sec<=2;
  $('feedbackAge').textContent=f?(data.feedback_age_sec.toFixed(1)+' 秒前'+(fresh?'':' · 已过期')):'尚未收到';
  $('task').textContent=f?(tasks[f.task]||f.task)+(fresh?'':'（反馈过期）'):'等待决策节点';
  $('reason').textContent=f?f.reason:'尚未收到 /qyg/decision/status，页面不会自行模拟决策结果。';
  const game=f&&f.game_status;
  $('receivedPhase').textContent=game?(phases[game.game_progress]||String(game.game_progress)):'—';
  $('receivedTime').textContent=game?game.stage_remain_time+' s':'—';
  $('inputAge').textContent=f&&Number.isFinite(f.game_age_sec)?f.game_age_sec.toFixed(1)+' s':'—';
  $('goal').textContent=f?(f.goal_configured&&f.goal?`(${f.goal.x}, ${f.goal.y}) · ${f.goal.yaw_deg}° · ${f.goal.frame_id}`:'导航目标尚未配置'):'等待决策反馈';
  $('goalNote').textContent=f&&f.goal_configured?'目标来自行为树黑板；等待真实 Nav2 执行反馈。':'导航目标尚未就绪，不会自动向默认原点下发目标。';
  $('action').textContent=f?f.action_name:'navigate_to_pose';$('navReady').textContent=f?(f.nav_server_ready?'已就绪':'尚未就绪'):'未知';
  $('navState').textContent=f?f.navigation_state:'—';$('distance').textContent=f&&Number.isFinite(f.distance_remaining)?f.distance_remaining.toFixed(2)+' m':'—';
  const group=data.groups[selected()];
  if(group){$('publishState').textContent=(group.enabled?'周期发送中 · '+group.rate_hz+' Hz':'周期未启用')+(group.last_sent_age_sec===null?'':' · 上次发送 '+group.last_sent_age_sec.toFixed(1)+' s 前');$('publishState').className='badge '+(group.enabled?'online':'');}
  const v=data.vision;
  $('visionState').textContent=v?(v.enabled?`发送中 · ${v.rate_hz} Hz · reference_valid=${v.reference_valid}`:'周期未启用')+(v.last_sent_age_sec===null?'':` · 上次发送 ${v.last_sent_age_sec.toFixed(1)} s 前`):'等待视觉测试状态';
  $('visionState').className='badge '+(v&&v.enabled?'online':'');
  $('eventList').replaceChildren();
  for(const event of data.events){const li=document.createElement('li'),time=document.createElement('time');time.textContent=event.time;li.append(time,document.createTextNode(event.text));$('eventList').append(li);}
  if(!data.events.length){const li=document.createElement('li');li.textContent='等待第一条发送或决策记录…';$('eventList').append(li);}
}
async function refresh(){const response=await fetch('/api/state');if(!response.ok)throw Error('无法读取后端状态');state=await response.json();display(state);}
function handle(fn){return()=>Promise.resolve().then(fn).catch(error=>notice(error.message,true));}
async function init(){
  const response=await fetch('/api/schema');if(!response.ok)throw Error('无法读取消息接口');
  const data=await response.json();schema=data.messages;token=data.token;
  for(const [name,spec] of Object.entries(schema))$('messageType').add(new Option(spec.command+' · '+spec.label,name));
  await refresh();renderFields();
  $('messageType').onchange=renderFields;$('loadValues').onclick=handle(renderFields);
  $('sendOnce').onclick=handle(()=>publish('once'));$('sendLoop').onclick=handle(()=>publish('start'));$('stopOne').onclick=handle(()=>publish('stop'));
  $('prepare').onclick=handle(()=>quick(1));$('start').onclick=handle(()=>quick(4));$('finish').onclick=handle(()=>quick(5));
  $('stopAll').onclick=handle(async()=>{await request({operation:'stop_all'});await refresh();notice('已停止全部周期测试输入。');});
  $('visionValid').onclick=handle(()=>vision('valid'));$('visionInvalid').onclick=handle(()=>vision('invalid'));$('visionStop').onclick=handle(()=>vision('stop'));
  $('fields').onsubmit=event=>event.preventDefault();
  notice('未建图也可先验证数据接收和等待原因。页面不会自动启动任何消息发布。');
  async function poll(){try{await refresh();}catch(error){$('connection').textContent='后端连接中断';$('connection').className='badge offline';notice(error.message,true);}setTimeout(poll,500);}
  setTimeout(poll,500);
}
init().catch(error=>notice(error.message,true));
