'use strict';
const $ = id => document.getElementById(id);
const tasks = {WAITING_INPUT:'等待比赛数据',WAITING_GAME:'等待比赛开始',WAITING_ROBOT:'等待有效血量数据',DEAD:'血量为0，等待存活状态',STOPPED:'比赛任务已停止',WAITING_GOAL:'等待目标配置',WAITING_NAV2:'等待导航就绪',WAITING_CANCEL:'等待上一目标结束',GO_CENTER:'正在前往中心点',AT_CENTER:'已到达中心目标',NAVIGATING:'正在执行导航任务',AT_GOAL:'已到达任务目标',VISION_WAIT_CANCEL:'视觉暂停：等待导航结束',VISION_HOLD:'发现目标，导航暂停',VISION_LOST_WAIT:'等待无目标确认',VISION_TIMEOUT:'视觉断流，保持暂停',WAITING_RECOVERY:'等待血量超过300',SUPPLY_NAV_FAILED:'补给导航失败，保持等待',NAV_FAILED:'导航未完成'};
const phases = ['未开始','准备阶段','十五秒自检','五秒倒计时','比赛中','结算中'];
const hints = {game_type:'4 = RMUL 3V3；5 = 步兵对抗',game_progress:'0 未开始 / 1 准备 / 2 自检 / 3 倒计时 / 4 比赛中 / 5 结算',stage_remain_time:'当前阶段剩余时间，单位秒',sync_time_stamp:'官方 NTP 同步 UNIX 时间；测试未提供时保留 0',current_hp:'当前血量',maximum_hp:'血量上限',shooter_barrel_cooling_value:'每秒热量冷却值',shooter_barrel_heat_limit:'热量上限，不是当前热量',chassis_power_limit:'底盘功率上限',bullet_speed_limit:'射击初速度上限',shooter_17mm_barrel_heat:'17mm 当前热量',shooter_42mm_barrel_heat:'42mm 当前热量',buffer_energy:'缓冲能量，J',projectile_allowance_17mm:'允许发弹量，不是弹仓实际余弹',damage_difference:'有符号：己方总伤害减对方总伤害',angle:'测速模块朝向，度，正北为 0',initial_speed:'实际发射初速度，m/s',launching_frequency:'射频，Hz',hit_position_x:'装甲检测面局部坐标，mm',hit_position_y:'装甲检测面局部坐标，mm',cooling_buff:'额外冷却直接值，不是百分比'};
Object.assign(tasks, {WAITING_PATROL_POINTS:'等待有效巡逻点',PATROL_WAIT:'已到巡逻点，等待中',PATROL_NAV_FAILED:'巡逻导航失败，保持当前点'});

const SKIP_PORTAL_KEY = 'qyg_studio_skip_portal_v1';
const THEME_KEY = 'qyg_studio_theme_v1';
const STUDIO_DRAFTS_KEY = 'qyg_bt_studio_drafts_v1';

let schema = {}, token = '', state = null, settings = {}, renderedMessage = null;
// 仅三个一级工作空间：design（设计）| configure（配置）| debug（调试）
let currentView = 'design';
let portalController = null;

const mode = () => state?.mode || {...settings,referee_publish:false,vision_publish:false};
const seconds = value => Number.isFinite(value)?value.toFixed(1)+' s':'—';
const fixed = (value, digits=2) => Number.isFinite(Number(value))?Number(value).toFixed(digits):String(value);
function sourceAge(data,key){const f=data.feedback;return f&&Number.isFinite(f[key])&&Number.isFinite(data.feedback_age_sec)?f[key]+data.feedback_age_sec:null;}

function normalizeWorkspace(view){
  if(view==='design'||view==='editor')return 'design';
  if(view==='configure'||view==='params'||view==='csv')return 'configure';
  if(view==='debug'||view==='pvp'||view==='test'||view==='referee')return 'debug';
  return 'design';
}

function applyThemePreference(pref){
  const root=document.documentElement;
  if(pref==='light'||pref==='dark'){
    root.setAttribute('data-theme',pref);
    try{localStorage.setItem(THEME_KEY,pref);}catch(_){}
  }else{
    root.removeAttribute('data-theme');
    try{localStorage.removeItem(THEME_KEY);}catch(_){}
  }
  const btn=$('themeToggle');
  if(btn){
    const label=pref==='dark'?'当前深色主题（点击切浅色）':pref==='light'?'当前浅色主题（点击跟随系统）':'跟随系统主题（点击切深色）';
    btn.title=label;
    btn.setAttribute('aria-label',label);
  }
}

function cycleTheme(){
  const cur=document.documentElement.getAttribute('data-theme')||'system';
  if(cur==='system')applyThemePreference('dark');
  else if(cur==='dark')applyThemePreference('light');
  else applyThemePreference('system');
}

function applyViewLayout(pvp, m){
  const real=m.input_source==='referee';
  document.body.dataset.view=currentView;
  document.body.classList.toggle('referee-locked',real);

  document.querySelectorAll('[data-view-btn]').forEach(btn=>{
    const active=btn.dataset.viewBtn===currentView;
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-selected',active?'true':'false');
  });

  const isDebug=currentView==='debug';
  if($('btStudioRoot'))$('btStudioRoot').hidden=isDebug;
  if($('debugWorkspace'))$('debugWorkspace').hidden=!isDebug;
  if($('patrolPanel'))$('patrolPanel').hidden=!pvp;
  if($('quickPanel'))$('quickPanel').hidden=real;
  if($('quickHpPanel'))$('quickHpPanel').hidden=real;
  if($('vision'))$('vision').hidden=real&&!m.vision_publish;

  const moreRef=$('moreRefereeDetails');
  if(moreRef&&real&&!moreRef.dataset.userToggled){
    moreRef.open=true;
  }
  if($('inputsHeading'))$('inputsHeading').textContent=real?'真实裁判只读观测（GameStatus / RobotStatus）':'更多裁判数据（全部 14 类消息）';
}

function setView(view, options){
  const opts=options||{};
  const next=normalizeWorkspace(view);
  currentView=next;
  if(next==='design'){
    window.QygBtStudio?.openSubTab?.('canvas');
  }else if(next==='configure'){
    const sub=opts.configSection||(view==='csv'?'csv':(view==='params'?'params':'configure'));
    window.QygBtStudio?.openSubTab?.(sub);
  }
  if(state){
    display(state);
  }else{
    applyViewLayout(false, mode());
  }
  if(next!=='debug'&&window.QygBtStudio?.onActivated){
    window.QygBtStudio.onActivated();
  }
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
  if(!el)return;
  if(!patrol||!patrol.count||patrol.count<=0){el.hidden=true;el.replaceChildren();return;}
  el.hidden=false;
  const maxShow=Math.min(patrol.count,16);
  const frag=document.createDocumentFragment();
  for(let i=1;i<=maxShow;i++){
    const chip=document.createElement('span');
    let cls='wp-chip', suffix='';
    if(i===patrol.current_point){
      if(taskCode==='PATROL_NAV_FAILED'){cls+=' failed';suffix=' · 失败';}
      else if(patrol.waiting){cls+=' waiting';suffix=visionPaused?' · 暂停':' · 等待';}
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

function updateGlobalPublishingIndicator(data, connected){
  const pill=$('globalPublishingBanner');
  if(!pill)return;
  if(!connected||!data){pill.hidden=true;return;}
  const active=[];
  for(const [name,g] of Object.entries(data.groups||{})){
    if(g&&g.enabled)active.push(`${name}(${g.rate_hz}Hz)`);
  }
  if(data.vision&&data.vision.enabled){
    active.push(`视觉(${data.vision.reference_valid?'true':'false'})`);
  }
  if(active.length===0){
    pill.hidden=true;
    return;
  }
  pill.hidden=false;
  $('globalPublishingText').textContent=`周期发送中：${active.slice(0,2).join('、')}${active.length>2?` +${active.length-2}`:''}`;
}

function applyModeControls(connected=true){
  const m=mode(), canRef=connected&&m.referee_publish, canVision=connected&&m.vision_publish;
  const anyVisionEnabled=Boolean(state?.vision?.enabled);
  document.body.classList.toggle('readonly-inputs',!canRef);
  for(const id of ['prepare','start','finish','sendOnce','stopOne','quickHpApply','quickHpInput']){
    if($(id))$(id).disabled=!canRef;
  }
  document.querySelectorAll('[data-quick-hp]').forEach(btn=>{btn.disabled=!canRef;});
  if($('sendLoop'))$('sendLoop').disabled=!canRef||schema[selected()]?.default_rate===0;
  if($('rate'))$('rate').disabled=!canRef;
  if($('countdown'))$('countdown').disabled=!canRef||selected()!=='GameStatus';
  const stopDisabled=!connected||(!canRef&&!canVision&&!anyVisionEnabled);
  if($('stopAll'))$('stopAll').disabled=stopDisabled;
  if($('globalStopAll'))$('globalStopAll').disabled=stopDisabled;
  for(const input of document.querySelectorAll('#fields input, #helpers input, #helpers select'))input.disabled=!canRef;
  if($('visionValid'))$('visionValid').disabled=!canVision;
  if($('visionInvalid'))$('visionInvalid').disabled=!canVision;
  if($('visionStop'))$('visionStop').disabled=!connected||(!canVision&&!anyVisionEnabled);
}
function notice(text, error=false){if(!$('notice'))return;$('notice').textContent=text;$('notice').className='notice compact-notice'+(error?' error':'');}
function selected(){return $('messageType')?.value||'';}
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
  const name=selected(), spec=schema[name], group=state?.groups?.[name];
  if(!spec||!group)return;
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
  await request(body);notice('ROS 后端已执行操作，请查看左侧决策实际反馈。');await refresh();
}
async function quick(phase){
  const gameType=state.feedback?.expected_game_type||state.groups.GameStatus.values.game_type||4;
  const data={...state.groups.GameStatus.values,game_type:gameType,game_progress:phase,stage_remain_time:phase===1?180:phase===4?300:0};
  await request({operation:'start',message:'GameStatus',values:data,rate_hz:1,countdown:phase===4});
  $('messageType').value='GameStatus';await refresh();renderFields();
  notice('已周期发送 '+phases[phase]+' 状态（1 Hz）。');
}
async function quickHp(hpVal){
  const hp=Math.max(0,Math.min(600,Math.round(Number(hpVal))));
  if(!Number.isFinite(hp))throw Error('请输入有效血量数值');
  const base=state?.groups?.RobotStatus?.values||{};
  const maxHp=Math.max(hp, Number(base.maximum_hp)||400);
  const data={...base,current_hp:hp,maximum_hp:maxHp};
  const rateHz=schema.RobotStatus.default_rate;
  await request({operation:'start',message:'RobotStatus',values:data,rate_hz:rateHz,countdown:false});
  if($('quickHpInput'))$('quickHpInput').value=String(hp);
  await refresh();
  notice(`已周期发送模拟血量 ${hp}/${maxHp}（${rateHz} Hz）。`);
}
async function vision(vState){
  await request({operation:'vision',state:vState});await refresh();
  notice(vState==='stop'?'已停止视觉测试发送（模拟断流）。':'已以 20 Hz 发送视觉目标参考 '+(vState==='valid'?'true':'false')+'。');
}

function display(data){
  const connText=data.ros_ok?'ROS 在线':'ROS 离线';
  $('connection').textContent=connText;
  $('connection').className='badge compact-badge '+(data.ros_ok?'online':'offline');
  if($('entryConnection')){$('entryConnection').textContent=data.ros_ok?'本地 ROS 后端在线':'ROS 后端离线';$('entryConnection').className='badge '+(data.ros_ok?'online':'offline');}

  const f=data.feedback, fresh=f&&data.feedback_age_sec<=2;
  const m=mode(), real=m.input_source==='referee';
  // 按实际巡逻能力（has_patrol / patrol 字段）识别任务类型，不再依赖文件名必须叫 pvp.xml。
  const hasPatrol=f?(typeof f.has_patrol==='boolean'?f.has_patrol:Boolean(f.patrol)):m.profile==='pvp';
  const runningTreeFile=f?.tree_xml?f.tree_xml.split('/').pop():'';
  const isCustomTree=Boolean(runningTreeFile&&runningTreeFile!=='center.xml'&&runningTreeFile!=='pvp.xml');
  const pvp=hasPatrol;
  applyViewLayout(pvp, m);
  updateGlobalPublishingIndicator(data, true);

  if($('sourcePill')){
    $('sourcePill').textContent=real?'真实裁判 · 只读':'Web 模拟输入';
    $('sourcePill').className='topbar-pill '+(real?'real-ref':'sim-ref');
  }

  $('missionMode').textContent=isCustomTree
    ?(pvp?`自定义巡逻 · ${runningTreeFile}`:`自定义决策 · ${runningTreeFile}`)
    :(pvp?'PVP · CSV 循环巡逻':'中心点 · 低血补给');
  if($('entryModeBadge'))$('entryModeBadge').textContent=$('missionMode').textContent;
  $('refereeMode').textContent=real?'真实裁判 · 只读':'Web 模拟裁判';
  $('refereeMode').className='badge '+(real?'':'online');
  $('visionMode').textContent=m.vision_publish?'视觉 · Web 测试':'视觉 · 自瞄锁定';
  $('visionMode').className='badge '+(m.vision_publish?'online':'');
  $('modeLockHint').textContent=real?'真实裁判只读保护（后端硬锁）':'Web 模拟调试通道';
  $('modeNote').textContent=`启动源：裁判=${m.input_source||'未知'} · 视觉=${m.vision_topic||'未知'}`;

  const mismatch=[];
  if(m.source_mismatch)mismatch.push('页面裁判来源与决策反馈不一致，模拟发布已锁定。');
  if(m.vision_mismatch)mismatch.push('页面视觉话题与决策实际订阅不一致，视觉测试已锁定。');
  $('sourceMismatch').hidden=!mismatch.length;$('sourceMismatch').textContent=mismatch.join(' ');

  $('feedbackAge').textContent=f?(data.feedback_age_sec.toFixed(1)+'s 前'+(fresh?'':' · 过期')):'尚未收到';
  let task=f?(tasks[f.task]||f.task):'等待决策节点';
  if(f?.patrol&&f.task==='NAVIGATING')task=`前往巡逻点 ${f.patrol.current_point} / ${f.patrol.count}`;
  $('task').textContent=task+(f&&!fresh?'（反馈过期）':'');
  $('reason').textContent=f?f.reason:'尚未收到 /qyg/decision/status，页面不会伪造决策状态。';
  $('missionCard').dataset.state=taskTone(f?.task, fresh);
  updateFlow(f, fresh, pvp);

  const game=f&&f.game_status;
  $('receivedPhase').textContent='阶段：'+(game?(phases[game.game_progress]||String(game.game_progress)):'—');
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
  $('robotFreshHint').textContent=f?.robot_received?(robotAgeVal!==null&&robotAgeVal<=(f.robot_timeout_sec||1.0)&&fresh?'数据新鲜':'血量已过期'):'等待 RobotStatus';

  const visionAge=f?.vision_age_sec;
  $('observedVision').textContent=f?.vision_received?(f.vision_valid?'有效目标':'参考无效'):'尚未收到';
  $('visionSubHint').textContent=f?.vision_received?`年龄 ${seconds(visionAge)}${!fresh?' · 反馈过期':visionAge>(f.vision_timeout_sec||0.2)?' · 观测超时':''}`:'未接入';

  const hasGoal=Boolean(f&&f.goal_configured&&f.goal);
  $('goalBox').className='goal-compact'+(hasGoal?' configured':'');
  const sym=$('targetSymbol');
  if(f?.goal_reached){sym.textContent='✓';sym.className='target-symbol compact reached';}
  else if(f?.navigation_state==='RUNNING'||f?.navigation_state==='SENDING'){sym.textContent='◎';sym.className='target-symbol compact running';}
  else {sym.textContent='＋';sym.className='target-symbol compact';}
  $('goal').textContent=f?(hasGoal?`(${fixed(f.goal.x)}, ${fixed(f.goal.y)}) · ${fixed(f.goal.yaw_deg,1)}° · ${f.goal.frame_id}`:'导航目标尚未配置'):'等待决策反馈';
  $('goal').title=hasGoal?`x=${f.goal.x}, y=${f.goal.y}, yaw=${f.goal.yaw_deg}°`:'';
  $('goalNote').textContent=hasGoal?'目标来自行为树黑板。':'目标未配置时保持等待，不发送默认原点。';
  $('action').textContent=f?f.action_name:'navigate_to_pose';
  $('navReady').textContent=f?(f.nav_server_ready?'就绪':'未就绪'):'未知';
  $('navState').textContent=f?f.navigation_state:'—';
  $('distance').textContent=f&&Number.isFinite(f.distance_remaining)?f.distance_remaining.toFixed(2)+' m':'—';

  const group=data.groups[selected()];
  if(group){
    $('publishState').textContent=real?(group.observed?`只读 · ${seconds(group.source_age_sec)}`:'只读 · 未收到'):(group.enabled?'发送中 · '+group.rate_hz+' Hz':'未发送')+(group.last_sent_age_sec===null?'':' · '+group.last_sent_age_sec.toFixed(1)+'s 前');
    $('publishState').className='badge '+((real?group.source_fresh:group.enabled)?'online':'');
  }
  $('quickNote').textContent=real?'真实裁判只读':'GameStatus · 1 Hz';
  $('inputDescription').textContent=real?'只读观测 GameStatus / RobotStatus':'展开编辑全部 14 类裁判消息';
  $('inputSafetyNote').textContent=real?'数据年龄来自决策接收时刻。':'页面失联超过 3 秒自动停止测试发布。';
  $('loadValues').textContent=real?'刷新观测字段':'载入后端当前字段值';
  $('visionNote').textContent=m.vision_publish?'20 Hz 模拟 /qyg/input/vision_target；失联 3 秒自动停止。':`当前视觉源：${f?.vision_topic||m.vision_topic||'未知'}（测试已锁定）。`;

  const patrol=f?.patrol;
  $('patrolLoad').textContent=patrol?(patrol.loaded?'已加载':'等待有效点表'):'等待反馈';
  $('patrolLoad').className='badge '+(patrol?.loaded?'online':(patrol?.load_error?'warn':''));
  $('patrolPoint').textContent=patrol?.current_point?`${patrol.current_point}/${patrol.count}`:'—';
  $('patrolCount').textContent=patrol?String(patrol.count):'—';
  $('patrolWait').textContent=patrol?seconds(patrol.wait_remaining_sec)+(patrol.waiting&&f.vision_pause_active?' · 暂停':''):'—';
  $('patrolCsv').textContent=patrol?.csv_path||'等待决策报告 CSV 路径';
  $('patrolNote').textContent=patrol?.load_error||'视觉暂停保留当前点；导航失败不自动跳点。';
  updatePatrolStepper(patrol, f?.task, Boolean(f?.vision_pause_active));

  const v=data.vision;
  $('visionState').textContent=v?(v.enabled?`发送中 · ${v.reference_valid}`:'未发送'):'等待状态';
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
  window.QygBtStudio?.onWorkbenchState?.(data, true);
}

async function refresh(){
  const response=await fetch('/api/state');
  if(!response.ok)throw Error('无法读取后端状态');
  state=await response.json();
  if(mode().input_source==='referee'&&selected())syncFieldsInPlace();
  display(state);
}
function handle(fn){return()=>Promise.resolve().then(fn).catch(error=>notice(error.message,true));}

function populateEntryRecentProjects(closeFn){
  const wrap=$('entryRecentWrap'), listEl=$('entryRecentList');
  if(!wrap||!listEl)return;
  let drafts=[];
  try{
    const raw=localStorage.getItem(STUDIO_DRAFTS_KEY);
    if(raw){const p=JSON.parse(raw);if(Array.isArray(p))drafts=p.slice(0,3);}
  }catch(_){}
  if(!drafts.length){wrap.hidden=true;return;}
  wrap.hidden=false;
  listEl.replaceChildren();
  for(const d of drafts){
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='entry-recent-item';
    const title=document.createElement('strong');
    title.textContent=d.draftName||d.projectName||'未命名草稿';
    const meta=document.createElement('small');
    meta.textContent=`${d.sourceLabel||'本地工程'}`;
    btn.append(title,meta);
    btn.addEventListener('click',()=>{
      window.QygBtStudio?.openDraftById?.(d.id);
      setView('design');
      closeFn();
    });
    listEl.append(btn);
  }
}

function initStarfield(){
  const overlay=$('entryOverlay'), canvas=$('starfieldCanvas');
  if(!overlay||!canvas)return null;
  const ctx=canvas.getContext('2d');
  if(!ctx)return null;

  const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const darkQuery=window.matchMedia('(prefers-color-scheme: dark)');
  const getPalette=()=>darkQuery.matches
    ? ['255,255,255','235,235,245','10,132,255','142,142,147']
    : ['0,122,255','60,60,67','142,142,147','10,132,255'];
  let palette=getPalette();
  let width=0, height=0, dpr=1, stars=[], rafId=0, running=false;

  function seedStars(){
    palette=getPalette();
    const count=Math.min(110,Math.max(48,Math.floor((width*height)/15000)));
    stars=Array.from({length:count},()=>{
      const depth=0.3+Math.random()*0.75;
      return {
        x:Math.random()*width,
        y:Math.random()*height,
        r:0.5+depth*1.05,
        depth,
        alpha:0.16+Math.random()*0.48,
        twinkle:0.005+Math.random()*0.012,
        phase:Math.random()*Math.PI*2,
        vx:(Math.random()-0.5)*0.03*depth,
        vy:-(0.015+Math.random()*0.05)*depth,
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
    if(reducedMotion)drawFrame();
  }

  function drawFrame(){
    ctx.clearRect(0,0,width,height);
    for(const s of stars){
      if(!reducedMotion){
        s.phase+=s.twinkle;
        s.x+=s.vx; s.y+=s.vy;
        if(s.x<-8)s.x=width+8;
        if(s.x>width+8)s.x=-8;
        if(s.y<-8)s.y=height+8;
        if(s.y>height+8)s.y=-8;
      }
      const a=Math.max(0.1,Math.min(0.9,s.alpha*(0.68+0.32*Math.sin(s.phase))));
      ctx.beginPath();
      ctx.fillStyle=`rgba(${s.rgb},${a.toFixed(3)})`;
      ctx.arc(s.x,s.y,s.r,0,Math.PI*2);
      ctx.fill();
    }
    if(!reducedMotion&&running)rafId=requestAnimationFrame(drawFrame);
  }

  function start(){
    if(running)return;
    running=true;
    resize();
    if(!reducedMotion)rafId=requestAnimationFrame(drawFrame);
  }
  function stop(){
    running=false;
    if(rafId){cancelAnimationFrame(rafId);rafId=0;}
  }
  function closeImmediate(){
    stop();
    overlay.hidden=true;
    overlay.classList.add('leaving');
    document.body.classList.remove('portal-open');
    document.body.classList.add('workbench-ready');
    window.QygBtStudio?.onActivated?.();
  }
  function close(){
    if(overlay.classList.contains('leaving')){closeImmediate();return;}
    stop();
    overlay.classList.add('leaving');
    document.body.classList.remove('portal-open');
    document.body.classList.add('workbench-ready');
    setTimeout(()=>{overlay.hidden=true;window.QygBtStudio?.onActivated?.();},260);
  }
  function open(){
    populateEntryRecentProjects(close);
    overlay.hidden=false;
    document.body.classList.add('portal-open');
    document.body.classList.remove('workbench-ready');
    requestAnimationFrame(()=>{overlay.classList.remove('leaving');});
    start();
  }

  const skipCheck=$('skipPortalCheck');
  let skipSaved=false;
  try{skipSaved=localStorage.getItem(SKIP_PORTAL_KEY)==='1';}catch(_){}
  if(skipCheck){
    skipCheck.checked=skipSaved;
    skipCheck.addEventListener('change',()=>{
      try{localStorage.setItem(SKIP_PORTAL_KEY,skipCheck.checked?'1':'0');}catch(_){}
    });
  }

  window.addEventListener('resize',()=>{if(running)resize();});
  darkQuery.addEventListener?.('change',()=>{if(running)seedStars();});
  window.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!overlay.hidden&&!overlay.classList.contains('leaving')){
      e.preventDefault();
      close();
    }
  });
  $('enterWorkbench')?.addEventListener('click',close);
  $('reopenPortal')?.addEventListener('click',open);

  populateEntryRecentProjects(close);
  if(skipSaved||reducedMotion){
    closeImmediate();
  }else{
    start();
  }
  return {open,close};
}

function bindControls(){
  try{
    const savedTheme=localStorage.getItem(THEME_KEY);
    if(savedTheme==='light'||savedTheme==='dark')applyThemePreference(savedTheme);
  }catch(_){}

  $('themeToggle')?.addEventListener('click',cycleTheme);
  document.querySelectorAll('[data-view-btn]').forEach(btn=>{
    btn.addEventListener('click',()=>setView(btn.dataset.viewBtn));
  });
  $('topbarProjectBtn')?.addEventListener('click',e=>{
    e.stopPropagation();
    if(currentView==='debug')setView('design');
    window.QygBtStudio?.toggleProjectMenu?.();
  });
  $('topbarCheckBtn')?.addEventListener('click',()=>{
    if(currentView==='debug')setView('design');
    window.QygBtStudio?.openIssuesDock?.();
  });
  $('openDeployDrawer')?.addEventListener('click',()=>{
    if(currentView==='debug')setView('design');
    window.QygBtStudio?.toggleDeployDrawer?.(true);
  });
  $('openCsvEditorBtn')?.addEventListener('click',()=>{
    setView('configure',{configSection:'csv'});
  });
  $('moreRefereeDetails')?.addEventListener('toggle',e=>{
    e.currentTarget.dataset.userToggled='1';
  });
  portalController=initStarfield();
}

async function init(){
  bindControls();
  window.QygWorkbench={
    getState:()=>state,
    getMode:()=>mode(),
    getToken:()=>token,
    setView,
    stopAllPublishing:()=>handle(async()=>{await request({operation:'stop_all'});await refresh();notice('已停止全部周期测试输入。');})(),
  };
  try{
    const response=await fetch('/api/schema');if(!response.ok)throw Error('无法读取消息接口');
    const data=await response.json();schema=data.messages;token=data.token;settings=data.settings||{input_source:'web'};
    $('quickHpNote').textContent=`RobotStatus · ${schema.RobotStatus.default_rate} Hz`;
    for(const [name,spec] of Object.entries(schema)){
      if(settings.input_source==='referee'&&!['GameStatus','RobotStatus'].includes(name))continue;
      $('messageType').add(new Option(spec.command+' · '+spec.label,name));
    }
    await refresh();renderFields();
    $('messageType').onchange=renderFields;$('loadValues').onclick=handle(renderFields);
    $('sendOnce').onclick=handle(()=>publish('once'));$('sendLoop').onclick=handle(()=>publish('start'));$('stopOne').onclick=handle(()=>publish('stop'));
    $('prepare').onclick=handle(()=>quick(1));$('start').onclick=handle(()=>quick(4));$('finish').onclick=handle(()=>quick(5));
    const stopHandler=handle(async()=>{await request({operation:'stop_all'});await refresh();notice('已停止全部周期测试输入。');});
    $('stopAll').onclick=stopHandler;
    if($('globalStopAll'))$('globalStopAll').onclick=stopHandler;
    document.querySelectorAll('[data-quick-hp]').forEach(btn=>{
      btn.addEventListener('click',handle(()=>quickHp(btn.dataset.quickHp)));
    });
    if($('quickHpApply'))$('quickHpApply').onclick=handle(()=>quickHp($('quickHpInput')?.value));
    $('visionValid').onclick=handle(()=>vision('valid'));$('visionInvalid').onclick=handle(()=>vision('invalid'));$('visionStop').onclick=handle(()=>vision('stop'));
    $('fields').onsubmit=event=>event.preventDefault();
    notice(settings.input_source==='referee'?'真实裁判只读模式：在服务器控制开始与结束。':'Web 模拟调试模式：测试发布不会自动启动，页面失联 3 秒自动停止。');
    async function poll(){try{await refresh();}catch(error){$('connection').textContent='连接中断';$('connection').className='badge compact-badge offline';if($('entryConnection')){$('entryConnection').textContent='后端连接中断';$('entryConnection').className='badge offline';}if($('sourcePill')){$('sourcePill').textContent='后端已断开';$('sourcePill').className='topbar-pill';}updateGlobalPublishingIndicator(null,false);applyModeControls(false);window.QygBtStudio?.onWorkbenchState?.(state, false);notice(error.message,true);}setTimeout(poll,500);}
    setTimeout(poll,500);
  }catch(error){
    $('connection').textContent='离线编辑';
    $('connection').className='badge compact-badge offline';
    if($('entryConnection')){$('entryConnection').textContent='后端离线 · 编辑器可用';$('entryConnection').className='badge offline';}
    if($('sourcePill')){$('sourcePill').textContent='离线编辑模式';$('sourcePill').className='topbar-pill';}
    updateGlobalPublishingIndicator(null,false);
    applyViewLayout(false, mode());
    applyModeControls(false);
    window.QygBtStudio?.onWorkbenchState?.(null, false);
    notice('本地 ROS 后端未连接：监控与模拟发布已锁定，「设计」与「配置」仍可完全离线使用。', true);
  }
}
init().catch(error=>notice(error.message,true));
