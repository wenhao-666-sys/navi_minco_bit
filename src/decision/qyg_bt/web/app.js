'use strict';
const $ = id => document.getElementById(id);
const tasks = {WAITING_INPUT:'等待比赛数据',WAITING_GAME:'等待比赛开始',WAITING_ROBOT:'等待有效血量数据',DEAD:'血量为0，等待存活状态',STOPPED:'比赛任务已停止',WAITING_GOAL:'等待目标配置',WAITING_NAV2:'等待导航就绪',WAITING_CANCEL:'等待上一目标结束',GO_CENTER:'正在前往中心点',AT_CENTER:'已到达中心目标',NAVIGATING:'正在执行导航任务',AT_GOAL:'已到达任务目标',VISION_WAIT_CANCEL:'视觉暂停：等待导航结束',VISION_HOLD:'发现目标，导航暂停',VISION_LOST_WAIT:'等待无目标确认',VISION_TIMEOUT:'视觉断流，保持暂停',WAITING_RECOVERY:'等待血量超过300',SUPPLY_NAV_FAILED:'补给导航失败，保持等待',NAV_FAILED:'导航未完成'};
const phases = ['未开始','准备阶段','十五秒自检','五秒倒计时','比赛中','结算中'];
const hints = {game_type:'4 = RMUL 3V3；5 = 步兵对抗',game_progress:'0 未开始 / 1 准备 / 2 自检 / 3 倒计时 / 4 比赛中 / 5 结算',stage_remain_time:'当前阶段剩余时间，单位秒',sync_time_stamp:'官方 NTP 同步 UNIX 时间；测试未提供时保留 0',current_hp:'当前血量',maximum_hp:'血量上限',shooter_barrel_cooling_value:'每秒热量冷却值',shooter_barrel_heat_limit:'热量上限，不是当前热量',chassis_power_limit:'底盘功率上限',bullet_speed_limit:'射击初速度上限',shooter_17mm_barrel_heat:'17mm 当前热量',shooter_42mm_barrel_heat:'42mm 当前热量',buffer_energy:'缓冲能量，J',projectile_allowance_17mm:'允许发弹量，不是弹仓实际余弹',damage_difference:'有符号：己方总伤害减对方总伤害',angle:'测速模块朝向，度，正北为 0',initial_speed:'实际发射初速度，m/s',launching_frequency:'射频，Hz',hit_position_x:'装甲检测面局部坐标，mm',hit_position_y:'装甲检测面局部坐标，mm',cooling_buff:'额外冷却直接值，不是百分比'};
Object.assign(tasks, {WAITING_PATROL_POINTS:'等待有效巡逻点',PATROL_WAIT:'已到巡逻点，等待中',PATROL_NAV_FAILED:'巡逻导航失败，保持当前点'});

let schema = {}, token = '', state = null, settings = {}, renderedMessage = null;
let currentView = 'test', manualView = false;
let portalController = null;

const mode = () => state?.mode || {...settings,referee_publish:false,vision_publish:false};
const seconds = value => Number.isFinite(value)?value.toFixed(1)+' s':'—';
const fixed = (value, digits=2) => Number.isFinite(Number(value))?Number(value).toFixed(digits):String(value);
function sourceAge(data,key){const f=data.feedback;return f&&Number.isFinite(f[key])&&Number.isFinite(data.feedback_age_sec)?f[key]+data.feedback_age_sec:null;}

function defaultViewFor(m, pvp){
  if(m.input_source==='referee')return 'referee';
  return pvp?'pvp':'test';
}

function applyViewLayout(pvp, m){
  const real=m.input_source==='referee';
  if(!manualView)currentView=defaultViewFor(m, pvp);
  document.body.dataset.view=currentView;

  document.querySelectorAll('[data-view-btn]').forEach(btn=>{
    const active=btn.dataset.viewBtn===currentView;
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-selected',active?'true':'false');
  });
  document.querySelectorAll('[data-entry-view]').forEach(btn=>{
    btn.classList.toggle('active',btn.dataset.entryView===currentView);
  });

  // Panel visibility rules per mode
  const showPatrol=currentView==='pvp'||pvp;
  const showQuick=currentView==='test'||(currentView==='pvp'&&!real);
  const showVision=currentView!=='referee'||m.vision_publish;

  $('patrolPanel').hidden=!showPatrol;
  $('quickPanel').hidden=!showQuick;
  $('vision').hidden=!showVision;

  // Dynamic heading for referee/inputs card
  $('inputsHeading').textContent=currentView==='referee'||real?'真实裁判观测字段':'裁判输入消息';

  // Sync sidebar visible links & clean sequential numbering
  $('patrolNav').hidden=!showPatrol;
  $('quickNav').hidden=!showQuick;
  $('visionNavLink').hidden=!showVision;
  let idx=1;
  for(const link of document.querySelectorAll('.sidebar .nav')){
    if(link.hidden)continue;
    const badge=link.querySelector('.nav-idx');
    if(badge)badge.textContent=String(idx++).padStart(2,'0');
  }

  // Contextual guard notice if user manually views a mode that differs from backend launch source
  const guard=$('viewGuardNotice');
  if(currentView==='test'&&real){
    guard.hidden=false;
    guard.textContent='当前后端以「真实裁判只读模式」启动：已切到决策测验布局供查看，但所有模拟裁判发布仍由后端硬锁拦截。';
  }else if(currentView==='pvp'&&!pvp){
    guard.hidden=false;
    guard.textContent='当前工作台处于 PVP 巡逻视图，但决策反馈未检测到 pvp.xml 巡逻树；启动 pvp.launch.py 后将显示实时 CSV 航点进度。';
  }else if(currentView==='referee'&&!real){
    guard.hidden=false;
    guard.textContent='当前为「真实裁判观测」精简大屏视图（已隐藏模拟按钮）；后端实际运行在模拟输入模式，切回「决策测验」可继续注入测试数据。';
  }else{
    guard.hidden=true;
  }
}

function setView(view){
  if(!['pvp','test','referee'].includes(view))return;
  currentView=view;
  manualView=true;
  document.querySelectorAll('[data-entry-view]').forEach(btn=>{
    btn.classList.toggle('active',btn.dataset.entryView===currentView);
  });
  if(state)display(state);
}

function taskTone(taskCode, fresh){
  if(!taskCode||!fresh)return 'idle';
  if(['DEAD','STOPPED','NAV_FAILED','SUPPLY_NAV_FAILED','PATROL_NAV_FAILED'].includes(taskCode))return 'danger';
  if(taskCode.startsWith('VISION_')||['PATROL_WAIT','WAITING_RECOVERY','WAITING_CANCEL'].includes(taskCode))return 'warn';
  if(['GO_CENTER','AT_CENTER','NAVIGATING','AT_GOAL'].includes(taskCode))return 'active';
  return 'idle';
}

function updateFlow(f, fresh, pvp){
  const steps=document.querySelectorAll('#taskFlow span');
  const labels=pvp?['比赛与血量','CSV 巡逻点','Nav2 导航','到点 / 等待']:['比赛与血量','补给 / 中心','Nav2 导航','到达 / 保持'];
  steps.forEach((el,i)=>{el.textContent=labels[i];el.className='';});
  if(!f||!fresh)return;
  const code=f.task||'';
  let activeIdx=-1, cls='active';
  if(['WAITING_INPUT','WAITING_GAME','WAITING_ROBOT','DEAD','STOPPED'].includes(code)){
    activeIdx=0;cls=['DEAD','STOPPED'].includes(code)?'danger':'warn';
  }else if(['WAITING_GOAL','WAITING_PATROL_POINTS','WAITING_NAV2'].includes(code)){
    activeIdx=1;cls='warn';
  }else if(code.startsWith('VISION_')||['GO_CENTER','NAVIGATING','WAITING_CANCEL','NAV_FAILED','SUPPLY_NAV_FAILED','PATROL_NAV_FAILED'].includes(code)){
    activeIdx=2;
    if(code.includes('FAILED'))cls='danger';
    else if(code.startsWith('VISION_')||code==='WAITING_CANCEL')cls='warn';
  }else if(['AT_CENTER','AT_GOAL','PATROL_WAIT','WAITING_RECOVERY'].includes(code)){
    activeIdx=3;cls=['PATROL_WAIT','WAITING_RECOVERY'].includes(code)?'warn':'active';
  }
  steps.forEach((el,i)=>{
    if(activeIdx<0)return;
    if(i<activeIdx)el.className='done';
    else if(i===activeIdx)el.className=cls;
  });
}

function updatePatrolStepper(patrol, taskCode, visionPaused){
  const el=$('patrolStepper');
  if(!patrol||!patrol.count||patrol.count<=0){el.hidden=true;el.replaceChildren();return;}
  el.hidden=false;
  const maxShow=Math.min(patrol.count,16);
  const frag=document.createDocumentFragment();
  for(let i=1;i<=maxShow;i++){
    const chip=document.createElement('span');
    let cls='wp-chip', suffix='';
    if(i===patrol.current_point){
      if(taskCode==='PATROL_NAV_FAILED'){cls+=' failed';suffix=' · 失败';}
      else if(patrol.waiting){cls+=' waiting';suffix=visionPaused?' · 暂停等待':' · 等待中';}
      else {cls+=' current';suffix=visionPaused?' · 视觉暂停':' · 当前';}
    }
    chip.className=cls;
    chip.textContent=`#${i}${suffix}`;
    frag.append(chip);
  }
  if(patrol.count>maxShow){
    const more=document.createElement('span');more.className='wp-chip';more.textContent=`+${patrol.count-maxShow}`;frag.append(more);
  }
  el.replaceChildren(frag);
}

function applyModeControls(connected=true){
  const m=mode(), canRef=connected&&m.referee_publish, canVision=connected&&m.vision_publish;
  const anyVisionEnabled=Boolean(state?.vision?.enabled);
  document.body.classList.toggle('readonly-inputs',!canRef);
  for(const id of ['prepare','start','finish','sendOnce','stopOne'])$(id).disabled=!canRef;
  $('sendLoop').disabled=!canRef||schema[selected()]?.default_rate===0;
  $('rate').disabled=!canRef;$('countdown').disabled=!canRef||selected()!=='GameStatus';
  $('stopAll').disabled=!connected||(!canRef&&!canVision&&!anyVisionEnabled);
  for(const input of document.querySelectorAll('#fields input, #helpers input, #helpers select'))input.disabled=!canRef;
  $('visionValid').disabled=!canVision;$('visionInvalid').disabled=!canVision;
  $('visionStop').disabled=!connected||(!canVision&&!anyVisionEnabled);
}
function notice(text, error=false){$('notice').textContent=text;$('notice').className='notice'+(error?' error':'');}
function selected(){return $('messageType').value;}
function inputValue(name){const el=$('field-'+name);if(el.type==='checkbox')return el.checked;return el.value;}
function values(){return Object.fromEntries(Object.keys(schema[selected()].fields).map(name=>[name,inputValue(name)]));}
function setField(name,value){const el=$('field-'+name);if(!el)return;if(el.type==='checkbox'){el.checked=Boolean(value);el.indeterminate=value===null;}else el.value=value===null?'':String(value);}

function syncFieldsInPlace(){
  const name=selected(), spec=schema[name], group=state?.groups?.[name];
  if(!spec||!group)return;
  if(renderedMessage!==name){renderFields();return;}
  for(const [field] of Object.entries(spec.fields))setField(field,group.values[field]);
  applyModeControls();
}

function renderFields(){
  const name=selected(), spec=schema[name], group=state.groups[name];
  renderedMessage=name;
  $('fields').replaceChildren();$('helpers').replaceChildren();
  $('messageInfo').textContent=spec.command+' · qyg_interfaces/msg/'+name+'\n'+spec.topic;
  $('rate').value=group.rate_hz;$('countdown').disabled=name!=='GameStatus';
  $('countdown').checked=name==='GameStatus'&&group.countdown;
  $('sendLoop').disabled=spec.default_rate===0;
  for(const [field,kind] of Object.entries(spec.fields)){
    const div=document.createElement('div');div.className='field';
    const label=document.createElement('label');label.htmlFor='field-'+field;label.textContent=field;
    const input=document.createElement('input');input.id='field-'+field;
    const value=group.values[field];
    if(kind==='boolean'){input.type='checkbox';input.checked=Boolean(value);input.indeterminate=value===null;}
    else {input.type=(kind==='uint64'||kind==='int64')?'text':'number';input.value=value===null?'':String(value);input.step=(kind==='float'||kind==='double')?'any':'1';}
    const small=document.createElement('small');small.textContent=kind+(hints[field]?' · '+hints[field]:'');
    div.append(label,input,small);$('fields').append(div);
  }
  $('constantInfo').textContent=Object.entries(spec.constants).map(([k,v])=>k+'='+v).join(' · ') || (mode().input_source==='referee'?'只读字段来自决策反馈；空白表示尚未观测到该字段。':'所有字段完整发送；未手动填写的零值不代表真实裁判状态。');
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
  applyModeControls();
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
  const gameType=state.feedback?.expected_game_type||state.groups.GameStatus.values.game_type||4;
  const data={...state.groups.GameStatus.values,game_type:gameType,game_progress:phase,stage_remain_time:phase===1?180:phase===4?300:0};
  await request({operation:'start',message:'GameStatus',values:data,rate_hz:1,countdown:phase===4});
  $('messageType').value='GameStatus';await refresh();renderFields();
  notice('已周期发送 '+phases[phase]+' 状态。界面只注入输入，任务由行为树选择。');
}
async function vision(state){
  await request({operation:'vision',state});await refresh();
  notice(state==='stop'?'已停止视觉测试发送；这与持续发送 false 不同。':'已周期发送目标参考'+(state==='valid'?'有效':'无效')+'，请确认决策使用测试话题。');
}

function display(data){
  $('connection').textContent=data.ros_ok?'本地 ROS 后端在线':'ROS 后端离线';
  $('connection').className='badge '+(data.ros_ok?'online':'offline');
  if($('livePill'))$('livePill').classList.toggle('offline',!data.ros_ok);
  if($('entryConnection')){$('entryConnection').textContent=$('connection').textContent;$('entryConnection').className=$('connection').className;}
  $('sidebarDot').className='dot'+(data.ros_ok?'':' offline');
  $('sidebarStatus').textContent=data.ros_ok?'已连接 ROS 2':'ROS 2 离线';

  const f=data.feedback, fresh=f&&data.feedback_age_sec<=2;
  const m=mode(), real=m.input_source==='referee';
  const pvp=f?.tree_xml?f.tree_xml.split('/').pop()==='pvp.xml':Boolean(f?.patrol)||m.profile==='pvp';
  applyViewLayout(pvp, m);

  $('missionNav').textContent=pvp?'PVP 巡逻':'中心点任务';
  $('missionMode').textContent=pvp?'PVP · CSV 循环巡逻':'中心点 · 低血补给';
  if($('entryModeBadge'))$('entryModeBadge').textContent=$('missionMode').textContent;
  $('missionSummary').textContent=currentView==='referee'
    ?'赛场只读监控：实时追踪裁判状态、血量、视觉参考、决策任务与导航执行。'
    :(pvp?'比赛开始 → CSV 循环巡逻；视觉有效时暂停，确认丢失后继续原巡逻点。':'比赛开始 → 中心点或低血补给；视觉暂停中心任务，补给优先。');
  $('refereeMode').textContent=real?'真实裁判 · 只读观测':'Web 模拟裁判 · 输入调试';
  $('refereeMode').className='badge '+(real?'':'online');
  $('visionMode').textContent=m.vision_publish?'视觉 · Web 测试可用':'视觉 · 自瞄输入 / 测试锁定';
  $('visionMode').className='badge '+(m.vision_publish?'online':'');
  $('modeLockHint').textContent=real?'真实裁判只读保护已启用':'调试输入通道已开启';
  $('modeNote').textContent=`启动配置：裁判 ${m.input_source||'未知'}；视觉 ${m.vision_topic||'未知'}。${real?'真实字段来自决策反馈，目前显示比赛状态和本机状态。':'模拟发布只修改决策输入，不改变裁判系统真实血量。'}`;

  const mismatch=[];
  if(m.source_mismatch)mismatch.push('页面裁判来源与决策反馈不一致，模拟发布已锁定。');
  if(m.vision_mismatch)mismatch.push('页面视觉话题与决策实际订阅不一致，视觉测试已锁定。');
  $('sourceMismatch').hidden=!mismatch.length;$('sourceMismatch').textContent=mismatch.join(' ');

  $('feedbackAge').textContent=f?(data.feedback_age_sec.toFixed(1)+' 秒前'+(fresh?'':' · 已过期')):'尚未收到';
  let task=f?(tasks[f.task]||f.task):'等待决策节点';
  if(f?.patrol&&f.task==='NAVIGATING')task=`前往巡逻点 ${f.patrol.current_point} / ${f.patrol.count}`;
  $('task').textContent=task+(f&&!fresh?'（反馈过期）':'');
  $('reason').textContent=f?f.reason:'尚未收到 /qyg/decision/status，页面不会自行模拟决策结果。';
  $('missionCard').dataset.state=taskTone(f?.task, fresh);
  updateFlow(f, fresh, pvp);

  const game=f&&f.game_status;
  $('receivedPhase').textContent=game?(phases[game.game_progress]||String(game.game_progress)):'—';
  $('receivedTime').textContent=game?game.stage_remain_time+' s':'—';
  $('inputAge').textContent=seconds(sourceAge(data,'game_age_sec'));

  const rs=f?.robot_status;
  $('robotHp').textContent=rs?`${rs.current_hp} / ${rs.maximum_hp}`:'—';
  const hpPct=(rs&&rs.maximum_hp>0)?Math.max(0,Math.min(100,(rs.current_hp/rs.maximum_hp)*100)):0;
  const hpFill=$('hpBarFill');
  hpFill.style.width=hpPct+'%';
  hpFill.className='meter-fill'+(rs?(rs.current_hp<100?' low':rs.current_hp<=300?' mid':''):'');

  const robotAgeVal=sourceAge(data,'robot_age_sec');
  $('robotAge').textContent=seconds(robotAgeVal);
  $('robotFreshHint').textContent=f?.robot_received?(robotAgeVal!==null&&robotAgeVal<=(f.robot_timeout_sec||1.0)&&fresh?'数据新鲜 · 正常监控':'血量数据已过期'):'等待 RobotStatus';

  // Feedback is slower than the visual stream; do not infer a live visual timeout
  // by adding feedback transport age to the sampled 250 Hz input age.
  const visionAge=f?.vision_age_sec;
  $('observedVision').textContent=f?.vision_received?(f.vision_valid?'有效目标':'参考无效'):'尚未收到';
  $('visionSubHint').textContent=f?.vision_received?`观测年龄 ${seconds(visionAge)}${!fresh?' · 反馈已过期':visionAge>(f.vision_timeout_sec||0.2)?' · 观测时已超时':''}`:'未接入或未发帧';

  const hasGoal=Boolean(f&&f.goal_configured&&f.goal);
  $('goalBox').className='goal-placeholder'+(hasGoal?' configured':'');
  const sym=$('targetSymbol');
  if(f?.goal_reached){sym.textContent='✓';sym.className='target-symbol reached';}
  else if(f?.navigation_state==='RUNNING'||f?.navigation_state==='SENDING'){sym.textContent='◎';sym.className='target-symbol running';}
  else {sym.textContent='＋';sym.className='target-symbol';}
  $('goal').textContent=f?(hasGoal?`(${fixed(f.goal.x)}, ${fixed(f.goal.y)}) · ${fixed(f.goal.yaw_deg,1)}° · ${f.goal.frame_id}`:'导航目标尚未配置'):'等待决策反馈';
  $('goal').title=hasGoal?`x=${f.goal.x}, y=${f.goal.y}, yaw=${f.goal.yaw_deg}°`:'';
  $('goalNote').textContent=hasGoal?'目标来自行为树黑板；执行状态与剩余距离见下方。':'导航目标尚未就绪，不会自动向默认原点下发目标。';
  $('action').textContent=f?f.action_name:'navigate_to_pose';
  $('navReady').textContent=f?(f.nav_server_ready?'已就绪':'尚未就绪'):'未知';
  $('navState').textContent=f?f.navigation_state:'—';
  $('distance').textContent=f&&Number.isFinite(f.distance_remaining)?f.distance_remaining.toFixed(2)+' m':'—';

  const group=data.groups[selected()];
  if(group){
    $('publishState').textContent=real?(group.observed?`只读 · ${seconds(group.source_age_sec)} · ${group.source_fresh?'新鲜':'观测已过期'}`:'只读 · 尚未收到决策输入'):(group.enabled?'周期发送中 · '+group.rate_hz+' Hz':'周期未启用')+(group.last_sent_age_sec===null?'':' · 上次发送 '+group.last_sent_age_sec.toFixed(1)+' s 前');
    $('publishState').className='badge '+((real?group.source_fresh:group.enabled)?'online':'');
  }
  $('quickNote').textContent=real?'请在裁判服务器控制真实比赛开始、结束；这里不能修改真实比赛。':'每秒发布 1 次模拟 GameStatus，其他输入不自动启动。';
  $('inputDescription').textContent=real?'只读显示决策收到的 GameStatus 与 RobotStatus；未收到时留空，过期数据保留标记。':'14 类模拟消息可编辑发布；请持续提供比赛状态和血量。';
  $('inputSafetyNote').textContent=real?'数据年龄来自决策接收时刻；页面断开不会停止电控转发。':'页面失联超过 3 秒会停止测试发布；停止输入后决策按自己的超时规则处理。';
  $('stopOne').textContent='停止本组测试发布';
  $('loadValues').textContent=real?'刷新观测字段':'载入后端当前字段值';
  $('inputNav').textContent=real?'裁判输入观测':'裁判数据注入';
  $('visionNote').textContent=m.vision_publish?'本次决策选择 Web 视觉测试。true 暂停，连续新鲜 false 满 1 秒恢复，停止发送模拟断流；发布状态不代表底盘停稳。':`本次视觉输入：${f?.vision_topic||m.vision_topic||'未知'}。Web 不向真实自瞄话题发送控制数据。`;

  const patrol=f?.patrol;
  $('patrolLoad').textContent=patrol?(patrol.loaded?'路线已加载':'等待有效点表'):'等待新版决策反馈';
  $('patrolLoad').className='badge '+(patrol?.loaded?'online':(patrol?.load_error?'warn':''));
  $('patrolPoint').textContent=patrol?.current_point?`${patrol.current_point} / ${patrol.count}`:'—';
  $('patrolCount').textContent=patrol?String(patrol.count):'—';
  $('patrolWait').textContent=patrol?seconds(patrol.wait_remaining_sec)+(patrol.waiting&&f.vision_pause_active?' · 暂停中':''):'—';
  $('patrolCsv').textContent=patrol?.csv_path||'等待决策报告 CSV 路径';
  $('patrolNote').textContent=patrol?.load_error||'视觉暂停保留当前点及剩余等待时间；导航失败不会自动跳点。';
  updatePatrolStepper(patrol, f?.task, Boolean(f?.vision_pause_active));

  const v=data.vision;
  $('visionState').textContent=v?(v.enabled?`发送中 · ${v.rate_hz} Hz · reference_valid=${v.reference_valid}`:'周期未启用')+(v.last_sent_age_sec===null?'':` · 上次发送 ${v.last_sent_age_sec.toFixed(1)} s 前`):'等待视觉测试状态';
  $('visionState').className='badge '+(v&&v.enabled?'online':'');

  $('eventList').replaceChildren();
  for(const event of data.events){
    const li=document.createElement('li'),time=document.createElement('time');
    if(event.text.startsWith('决策：'))li.className='evt-decision';
    else if(event.text.startsWith('视觉'))li.className='evt-vision';
    else if(event.text.includes('锁定')||event.text.includes('失联'))li.className='evt-warn';
    time.textContent=event.time;li.append(time,document.createTextNode(event.text));$('eventList').append(li);
  }
  if(!data.events.length){const li=document.createElement('li');li.textContent='等待第一条发送或决策记录…';$('eventList').append(li);}
  applyModeControls();
}

async function refresh(){
  const response=await fetch('/api/state');
  if(!response.ok)throw Error('无法读取后端状态');
  state=await response.json();
  if(mode().input_source==='referee'&&selected())syncFieldsInPlace();
  display(state);
}
function handle(fn){return()=>Promise.resolve().then(fn).catch(error=>notice(error.message,true));}

function initStarfield(){
  const overlay=$('entryOverlay'), canvas=$('starfieldCanvas');
  if(!overlay||!canvas)return null;
  const ctx=canvas.getContext('2d');
  if(!ctx)return null;

  const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const palette=['255,255,255','226,232,240','186,230,253','203,213,225'];
  let width=0, height=0, dpr=1, stars=[], meteors=[], rafId=0, running=false, warp=0;
  let pointer={x:0,y:0,tx:0,ty:0};

  function seedStars(){
    const count=Math.min(220,Math.max(95,Math.floor((width*height)/7600)));
    stars=Array.from({length:count},()=>{
      const depth=0.2+Math.random()*0.95;
      return {
        x:Math.random()*width,
        y:Math.random()*height,
        r:0.45+depth*1.15,
        depth,
        alpha:0.22+Math.random()*0.72,
        twinkle:0.006+Math.random()*0.018,
        phase:Math.random()*Math.PI*2,
        vx:(Math.random()-0.5)*0.05*depth,
        vy:-(0.025+Math.random()*0.09)*depth,
        rgb:palette[Math.floor(Math.random()*palette.length)]
      };
    });
  }

  function resize(){
    dpr=Math.min(window.devicePixelRatio||1,2);
    width=window.innerWidth;
    height=window.innerHeight;
    canvas.width=Math.floor(width*dpr);
    canvas.height=Math.floor(height*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
    seedStars();
    if(reducedMotion)drawFrame(0);
  }

  function spawnMeteor(){
    if(meteors.length>=2||Math.random()>0.012)return;
    const speed=9+Math.random()*7;
    meteors.push({
      x:Math.random()*width*0.85+width*0.1,
      y:Math.random()*height*0.35,
      vx:-speed*0.85,
      vy:speed*0.52,
      len:75+Math.random()*85,
      life:1
    });
  }

  function drawFrame(now){
    ctx.clearRect(0,0,width,height);
    pointer.x+=(pointer.tx-pointer.x)*0.05;
    pointer.y+=(pointer.ty-pointer.y)*0.05;
    const cx=width*0.5, cy=height*0.5;
    const fg=[];

    for(const s of stars){
      if(!reducedMotion){
        s.phase+=s.twinkle;
        if(warp>0.01){
          s.x+=(s.x-cx)*0.032*warp*s.depth;
          s.y+=(s.y-cy)*0.032*warp*s.depth;
        }else{
          s.x+=s.vx;
          s.y+=s.vy;
        }
        if(s.x<-10)s.x=width+10;
        if(s.x>width+10)s.x=-10;
        if(s.y<-10)s.y=height+10;
        if(s.y>height+10)s.y=-10;
      }
      const px=s.x+pointer.x*18*s.depth;
      const py=s.y+pointer.y*14*s.depth;
      const a=Math.max(0.12,Math.min(1,s.alpha*(0.65+0.35*Math.sin(s.phase))));
      if(s.depth>0.85)fg.push({x:px,y:py,a});

      ctx.beginPath();
      if(warp>0.05){
        const dx=(px-cx)*0.05*warp*s.depth;
        const dy=(py-cy)*0.05*warp*s.depth;
        ctx.strokeStyle=`rgba(${s.rgb},${a.toFixed(3)})`;
        ctx.lineWidth=s.r;
        ctx.moveTo(px-dx,py-dy);
        ctx.lineTo(px,py);
        ctx.stroke();
      }else{
        ctx.fillStyle=`rgba(${s.rgb},${a.toFixed(3)})`;
        ctx.arc(px,py,s.r,0,Math.PI*2);
        ctx.fill();
        if(s.r>1.45){
          ctx.fillStyle=`rgba(${s.rgb},${(a*0.18).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px,py,s.r*3.1,0,Math.PI*2);
          ctx.fill();
        }
      }
    }

    // Subtle monochrome orbital constellation filaments
    ctx.lineWidth=0.6;
    for(let i=0;i<fg.length;i++){
      for(let j=i+1;j<fg.length;j++){
        const dx=fg[i].x-fg[j].x, dy=fg[i].y-fg[j].y;
        const dist2=dx*dx+dy*dy;
        if(dist2<10500){
          const alpha=(1-dist2/10500)*0.09;
          ctx.strokeStyle=`rgba(226,232,240,${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(fg[i].x,fg[i].y);
          ctx.lineTo(fg[j].x,fg[j].y);
          ctx.stroke();
        }
      }
    }

    if(!reducedMotion){
      spawnMeteor();
      for(let i=meteors.length-1;i>=0;i--){
        const m=meteors[i];
        m.x+=m.vx;m.y+=m.vy;m.life-=0.024;
        if(m.life<=0||m.x<-200||m.y>height+200){meteors.splice(i,1);continue;}
        const grad=ctx.createLinearGradient(m.x,m.y,m.x-m.vx*(m.len/14),m.y-m.vy*(m.len/14));
        grad.addColorStop(0,`rgba(255,255,255,${(m.life*0.88).toFixed(3)})`);
        grad.addColorStop(0.45,`rgba(186,230,253,${(m.life*0.32).toFixed(3)})`);
        grad.addColorStop(1,'rgba(186,230,253,0)');
        ctx.strokeStyle=grad;
        ctx.lineWidth=1.4;
        ctx.beginPath();
        ctx.moveTo(m.x,m.y);
        ctx.lineTo(m.x-m.vx*(m.len/14),m.y-m.vy*(m.len/14));
        ctx.stroke();
      }
      if(running)rafId=requestAnimationFrame(drawFrame);
    }
  }

  function start(){
    if(running)return;
    running=true;
    warp=0;
    resize();
    if(!reducedMotion)rafId=requestAnimationFrame(drawFrame);
  }
  function stop(){
    running=false;
    if(rafId){cancelAnimationFrame(rafId);rafId=0;}
  }
  function close(){
    if(overlay.classList.contains('leaving'))return;
    warp=1;
    overlay.classList.add('leaving');
    document.body.classList.remove('portal-open');
    document.body.classList.add('workbench-ready');
    setTimeout(()=>{overlay.hidden=true;stop();},560);
  }
  function open(){
    overlay.hidden=false;
    document.body.classList.add('portal-open');
    document.body.classList.remove('workbench-ready');
    requestAnimationFrame(()=>{overlay.classList.remove('leaving');});
    start();
  }

  window.addEventListener('resize',()=>{if(running)resize();});
  overlay.addEventListener('pointermove',e=>{
    pointer.tx=(e.clientX/Math.max(1,width)-0.5)*2;
    pointer.ty=(e.clientY/Math.max(1,height)-0.5)*2;
  });
  window.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!overlay.hidden&&!overlay.classList.contains('leaving')){
      e.preventDefault();
      close();
    }
  });
  $('enterWorkbench')?.addEventListener('click',close);
  $('reopenPortal')?.addEventListener('click',open);
  document.querySelectorAll('[data-entry-view]').forEach(btn=>{
    btn.addEventListener('click',()=>setView(btn.dataset.entryView));
  });

  start();
  return {open,close};
}

function initDynamicInteractions(){
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  document.addEventListener('pointermove',e=>{
    const card=e.target.closest?.('.panel, .tele-card, .view-tab');
    if(!card)return;
    const rect=card.getBoundingClientRect();
    card.style.setProperty('--mx',(e.clientX-rect.left)+'px');
    card.style.setProperty('--my',(e.clientY-rect.top)+'px');
  },{passive:true});

  document.addEventListener('pointerdown',e=>{
    const btn=e.target.closest?.('button:not(:disabled):not(.text-button)');
    if(!btn)return;
    const rect=btn.getBoundingClientRect();
    const ripple=document.createElement('span');
    ripple.className='btn-ripple';
    ripple.style.left=(e.clientX-rect.left)+'px';
    ripple.style.top=(e.clientY-rect.top)+'px';
    btn.appendChild(ripple);
    setTimeout(()=>ripple.remove(),580);
  });
}

function bindControls(){
  const links=Array.from(document.querySelectorAll('.sidebar .nav'));
  links.forEach(link=>link.addEventListener('click',()=>{
    links.forEach(item=>item.classList.toggle('active',item===link));
  }));
  document.querySelectorAll('[data-view-btn]').forEach(btn=>{
    btn.addEventListener('click',()=>setView(btn.dataset.viewBtn));
  });
  portalController=initStarfield();
  initDynamicInteractions();
}

async function init(){
  bindControls();
  const response=await fetch('/api/schema');if(!response.ok)throw Error('无法读取消息接口');
  const data=await response.json();schema=data.messages;token=data.token;settings=data.settings||{input_source:'web'};
  for(const [name,spec] of Object.entries(schema)){
    if(settings.input_source==='referee'&&!['GameStatus','RobotStatus'].includes(name))continue;
    $('messageType').add(new Option(spec.command+' · '+spec.label,name));
  }
  await refresh();renderFields();
  $('messageType').onchange=renderFields;$('loadValues').onclick=handle(renderFields);
  $('sendOnce').onclick=handle(()=>publish('once'));$('sendLoop').onclick=handle(()=>publish('start'));$('stopOne').onclick=handle(()=>publish('stop'));
  $('prepare').onclick=handle(()=>quick(1));$('start').onclick=handle(()=>quick(4));$('finish').onclick=handle(()=>quick(5));
  $('stopAll').onclick=handle(async()=>{await request({operation:'stop_all'});await refresh();notice('已停止全部周期测试输入。');});
  $('visionValid').onclick=handle(()=>vision('valid'));$('visionInvalid').onclick=handle(()=>vision('invalid'));$('visionStop').onclick=handle(()=>vision('stop'));
  $('fields').onsubmit=event=>event.preventDefault();
  notice(settings.input_source==='referee'?'真实裁判只读模式：在服务器控制开始和结束。':'模拟输入模式：发布数据只作用于决策；页面不会自动启动发布。');
  async function poll(){try{await refresh();}catch(error){$('connection').textContent='后端连接中断';$('connection').className='badge offline';if($('livePill'))$('livePill').classList.add('offline');if($('entryConnection')){$('entryConnection').textContent='后端连接中断';$('entryConnection').className='badge offline';}$('sidebarDot').className='dot offline';$('sidebarStatus').textContent='后端已断开';applyModeControls(false);notice(error.message,true);}setTimeout(poll,500);}
  setTimeout(poll,500);
}
init().catch(error=>notice(error.message,true));
