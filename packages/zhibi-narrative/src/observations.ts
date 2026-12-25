// 正式稿按来源场景和授权判断。视角不明的叙述及待确认的在场动作，额外排除私念和隐秘线索。

const mental = /心[里中底头想知声算动碎沉紧软凉死慌乱痛疼惊寒灰思绪情]|[放安伤动多疑私甘忍死分变寒灰定]了?心|脑[中海]|念头|内心|默[念想]|暗[想忖自]|记[得起忆]|回[忆想]|想[起到着法]|梦[见中里]|做梦|幻想|想象|臆想|妄想|假想|设想|企图|试图|想把|以为|知道|明白|认[定出为]|意识到|打算|决定|猜[测想]|推[断测]|怀疑|疑虑|料到|盘算|琢磨|仿佛|假如|如果|也许|要是|万一|既然|虽然|尽管|哪怕|听说|得知|据[说闻称]|传闻|听人说|发现|发觉|察觉|觉[得察]|感到|感觉|确认|确信|断定|担心|生怕|害怕|唯恐|恐怕|只怕|就怕|怕|恨意|怒意|杀意|敌意|不安|愧疚|委屈|困惑/u;
const concealed = /暗[中地藏]|私下|偷偷|悄悄|悄然|背着|背地|独自|无人|没人|不为人知|瞒着|瞒过|瞒住|避人耳目|掩人耳目|神不知鬼不觉|人不知鬼不觉|不知不觉|不声不响|无声无息|悄无声息|趁人不备|趁着无人|四下无人|趁人不注意|趁人没注意|佯装|假装|伪装|装作|装成|装出|装模作样|故作|假意|假借|冒充|假冒|扮作|扮成|(?:避开|避过|躲开|躲过|躲避|绕开|甩开|支开|调开|避着|躲着).{0,4}(?:众人|所有人|大家|旁人|别人|他人|人们|人群|耳目|视线|目光|看守|守卫|门卫|警卫|巡丁|保安|同事|同伴|家人|掌柜|领班|伙计|老板|监控|镜头|检查|追查|搜查)|原来|其实|真正|真相|秘密|幕后|隐瞒|隐藏|故意|注定|竟是|才是|趁|免得|以免|以防|防备|防着|提防|谨防|防[人被他她我]|(?:^|[，,；;])防|不知情|[没不](?:注意|留神|防备)|未察觉|只让|仅让|只对|仅对|只给.{0,6}看/u;
const inferredIntent = /因为|由于|为了|意味着|证明|就是/u;
// 以下词语在叙述句中属于未发生意图、心理揣测、假设或避人隐匿，但在纯引号对白里可自然出现，因此仅筛叙述部分。
const narrationMental = /似乎|好像|准备|想要|差点|险些|几乎|正要|刚要|快要|将要|本来要|原本要|欲[把将]|希望|巴不得|恨不得|梦[见到]|(?<!理)想(?=$|[，,；;。！？!?]|(?:过|了|让|叫|请|着|念|必|来|得|把|将|给|拿|取|交|递|放|留|带|收|关|开|去|走|回|藏|躲|逃|偷|换|找|说|问|看|听|买|写|借|杀|骗|趁|要))|不敢|没敢|未敢|不愿|不肯|不想|不忍|不舍|不甘|无意|刻意|执意|决意|考虑|思索|思考|思量|思忖|寻思|犹豫|纠结|迟疑|权衡|斟酌|掂量|盼着|盼望|期盼|期待|企盼|指望|奢望|渴望|愿望|祈祷|祈愿|懊悔|后悔|遗憾|庆幸|甘愿|情愿|宁愿|宁可|只愿|但愿|打定主意|拿定主意|萌生|起意|动念|意欲|存心|蓄意|筹划|图谋|估计|估算|估摸|预估|预料|料想|揣测|揣度|臆测|推想|判断|判定|兴许|或许|大概|大约|大致|多半|大半|想必|想来|按理|按说|貌似|宛如|犹如|像是|像要|说不定|说不准|保不齐|搞不好|未必|不一定|没准|准是|八成|十有八九|应该|应当|若是|若非|若不|若真|倘若|倘使|假若|假使|设若|如若|一旦|除非|只要|就算|即使|纵使|纵然|与其/u;
const narrationConcealed = /避开|避过|躲开|躲过|绕开|甩开|支开|调开|支走|引开|调走|避着|躲着|骗过|蒙过|哄过|糊弄|蒙混|不露声色|不动声色|无意[中里间]|不经意|暗暗|暗里|私自|擅自|偷偷摸摸|鬼鬼祟祟|遮遮掩掩|背人|避人|独自一人|孤身一人|瞒天过海|躲[在进到回入]|藏[在身匿]|匿[在身迹]|潜[入进出行伏]|隐匿|暗处|密室|暗室|密道|暗道|视线外|视野外|死角|低语|耳语|私语|窃窃私语|密语|密谈|密议|密商|密谋|附耳|耳边|贴耳|咬耳朵|压低声音|压着声音|嘀咕/u;
// 已发生的伤病、死亡可以作为正式前文，但不能单凭这类断言推断旁人在场。
const omniscientClaim = /身份(?![证牌卡])|身世|命运|宿命|前途|结局|安排妥当|早已安排|命中注定|因果|报应|内情|底细|来历|阴谋|诡计|骗局|企图|动机|用意|居心|心机|冤屈|恩怨|误会|谎言|会死|必死|要死|将死|快死|永远|必然|迟早|早晚|再也[不没]/u;
const abstractClaim = new RegExp(omniscientClaim.source + "|有伤|受伤|重伤|轻伤|有病|生病|中毒|已死|死了|丧命|遇害|身亡", "u");

const privateAudio = /(?:耳机|耳麦|听筒|耳塞).{0,8}(?:传来|响起|响了)/u;
const ambientSound = /^.{1,12}听[见到][一二三四五六七八九十几两数0-9]+声[\p{L}]{1,5}[。！？!?.]?$/u;
const perception = /听见|听到|看见|看到|瞧见|摸到|闻到/u;
const perceptionGlobal = new RegExp(perception.source, "gu");
const exclusiveRecipient = /(?:只让|仅让|只给)([\p{L}·]{1,8})(?:看|听|瞧)/gu;
const subordinateEnd = /(?:时|之时|之际|之前|之后|以前|以后)$/u;
const eventBoundaryEnd = /(?:(?:离开|离去|走出|走进|走回|走到|走过|回到|来到|经过|路过|穿过|退出|退回|开门|关门|停下|起身|坐下|站起|翻开|打开|合上|收起|接过|拿起|取出|放下|搁下|交还|归还|锁上|反锁|驶离|驶过|靠岸|进站|出站|返航|散场|晚饭|早饭|午饭|打烊|收摊).{0,10}|[了过起完好住上下开关灭亮停响走来回进出离])[前后]$/u;

// 处置式单字与双字物理谓语；主句与省略同主语的续接分句共用同一保守词集。
const disposalSingle = "[交递送放留扣搁挂摆装收封塞推插压贴藏移挪折叠翻摊扔拧搬系绑摔披铺抛转带拿取提拎抱扛背托拢按摁扶拉扯拽掀揭摘解拆剪割撕砸敲拍扫擦拭抹倒泼洒点吹熄灭开关锁掩挡堵遮盖蒙裹包卷捆栓拴卡嵌钉焊洗刷靠夹竖排堆立架搭垫撑]";
const disposalComp = "[给到在进上下了开回起出向好过断紧成住稳平正严实干净掉碎走来去完光灭亮着]";
const disposalTwo = "(?:反锁|上锁|锁紧|锁好|锁上|锁住|扣紧|扣好|扣上|关紧|关好|关上|关掉|熄灭|吹灭|吹熄|点亮|打开|合上|合拢|合紧|掀开|揭开|拆开|解开|松开|拉开|推开|移开|挪开|搬开|压实|压紧|压住|压平|压回|放回|放好|放下|搁下|收好|收起|收回|递出|递回|交出|交回|交还|归还|退回|送回|送出|拿走|拿回|取走|取回|带走|带回|塞回|塞进|推回|推倒|拉上|拉紧|拉回|系紧|系好|绑紧|绑好|拴紧|拴好|折好|叠好|摊开|展开|卷起|包好|裹紧|封好|封死|封住|封上|贴紧|贴好|贴上|挂好|挂上|摆好|摆正|扶正|扶起|拎起|提起|抱起|举起|擦干|擦净|抹平|拧紧|拧开|拔出|拔掉|插好|插进|按住|按紧|摁住|摁灭|遮住|盖好|盖上|盖严|挡住|堵住|倒掉|倒出|泼掉|烧掉|撕碎|撕掉|剪断|割断|砸碎|砸开|摔碎|摔在)";
const disposalAdverbSuffix = /(?:刚|才|又|再|也|便|就|只|却|先|正|已经|顺手|随手|伸手|低头|抬头|转身|回身|起身|上前|轻轻地?|慢慢地?|缓缓地?|连忙|赶紧|立刻|马上|直接|当场|当面|当众|一边)$/u;
const disposalActorForbidden = /(?:地|自己|所有人|众人|大家|旁人|别人|他人|看守|耳目|视线|目光)$/u;
const subjectDisposal = new RegExp(`^([^把将]{1,14})[把将].{1,22}(?:${disposalSingle}${disposalComp}.{0,24}|${disposalTwo}.{0,16})$`, "u");
const omittedDisposal = new RegExp(`^(?:又|再|却|只|随后|顺手|轻轻|慢慢|连忙|赶紧|便|就|才|并|一边)?[把将].{1,22}(?:${disposalSingle}${disposalComp}.{0,24}|${disposalTwo}.{0,16})$`, "u");

function matchesSubjectDisposal(clause: string): boolean {
  const match = subjectDisposal.exec(clause);
  if (match === null) return false;
  let actor = match[1]!.trim();
  while (disposalAdverbSuffix.test(actor)) {
    const stripped = actor.replace(disposalAdverbSuffix, "").trim();
    if (stripped.length === 0) return false;
    actor = stripped;
  }
  return actor.length >= 1 && actor.length <= 8 && !disposalActorForbidden.test(actor);
}

// 押送、携带并位移的可见动作（如“押着……往……走去”“押他出了库房”“架着她走出门”）。
const escortBody = "(?:押|带|领|引|扶|架|拉|拖|推|扛|背|抱|提|拎|捧|端|举|牵|护送|陪同)(?:着|了|起|住)?[\\p{L}\\p{N}·]{1,12}(?:(?:往|向|朝|顺着|沿着)[\\p{L}\\p{N}·]{1,12}(?:走去|走来|走出|走进|走回|过去|过来|去了|来了|去|来|移动|离开)|(?:出了|进了|上了|下了|走进|走出|走回|离开|登上|下到|走了出去|走了进来)[\\p{L}\\p{N}·]{0,12})";
const subjectEscort = new RegExp(`^.{1,14}${escortBody}$`, "u");
const omittedEscort = new RegExp(`^(?:又|再|随后|便|就|一左一右|转身|起身|弯着腰|低着头|快步)?${escortBody}$`, "u");

// 贴近/围拢/迎上来的现场趋近动作（常见于新主语/并列施事者接续押送离场）。
const approachMotion = /^[\p{L}\p{N}· ]{1,16}(?:挨上来|围上来|迎上来|凑上来|冲上来|赶上来|跟上来|挤上来|逼上来|靠上来|靠过来|围过来|凑过来|迎过来|走过来|走过去|走上前|上前来|跑过来|跑过去|退过去|退回来|退出来|围拢过来|靠拢过来|站了出来|走了出来|走了进来|走了过去|走了过来)了?$/u;

// 持物姿态与路径位移离场（如“双手托稳木匣，弯着腰顺墙根往巷口去了”）。
const abstractObject = /关系|感情|信任|希望|念想|后路|生路|退路|线索|证据|局势|局面|气氛|事情|案子|计划|决定|约定|协议|婚约|生意|战争|谈判|风声|消息|传言|名声|声誉|前程|时间|机会|时机|权力|主动|把柄|立场|主意|原则|底线|优势|筹码/u;
const holdingVerb = "(?:托|拎|提|抱|捧|端|拿|握|抓|扶|夹|扛|背|摁|按|攥|拽|牵)(?:稳|紧|住|牢|起|好|着)";
const subjectHolding = new RegExp(`^[\\p{L}\\p{N}·]{1,12}(?:双手|两手|一手|单手|左手|右手|怀里|腋下|臂弯里)?${holdingVerb}了?([\\p{L}\\p{N}·]{1,16})$`, "u");
const omittedHolding = new RegExp(`^(?:又|再|随后|便|就)?(?:双手|两手|一手|单手|左手|右手|怀里|腋下|臂弯里)?${holdingVerb}了?([\\p{L}\\p{N}·]{1,16})$`, "u");
const postureMod = "(?:弯着腰|低着头|猫着腰|弓着背|侧着身|俯着身|贴着墙|扶着墙|快步|大步|小步|转身|起身)";
const pathMod = "(?:沿着|顺着|沿|顺|贴着|穿过|绕过)[\\p{L}\\p{N}·]{1,10}";
const dirDepart = "(?:往|向|朝)[\\p{L}\\p{N}·]{1,10}(?:去了|走了|走去|走来|跑去|赶去|退去|离去|离开|过去|过来|出去|进去|上去|下去|回去|去|走)";
const pathDepartureCore = `(?:${postureMod}(?:${pathMod})?${dirDepart}|${pathMod}${dirDepart})`;
const subjectPathDeparture = new RegExp(`^(?!${postureMod})[\\p{L}\\p{N}·]{1,10}${pathDepartureCore}$`, "u");
const omittedPathDeparture = new RegExp(`^(?:又|再|随后|便|就)?${pathDepartureCore}$`, "u");

function matchesConcreteHolding(pattern: RegExp, clause: string): boolean {
  const match = pattern.exec(clause);
  return match !== null && !abstractObject.test(match[1]!);
}

// 物理物件的状态落定与声光变化（灯灭了、门关上了、锁扣紧了、盖板落回原位等）。
// 禁止无结果补语的裸字形容词/介词（如“与他无关”“局势很紧”）与抽象主语。
const abstractStateSubject = /关系|感情|信任|希望|念想|后路|生路|退路|线索|证据|局势|局面|气氛|事情|案子|计划|决定|约定|协议|婚约|生意|战争|谈判|风声|消息|传言|名声|声誉|前程|心情|神情|脸色|语气|态度|话头|话题|[很太极最真更不没未较甚]$/u;
const stateResult = /^([\p{L}\p{N}·]{1,14})(?:(?:灭|熄|亮|暗|开|关|合|停|响|断|裂|碎|倒|塌|沉|浮|落|掉)(?:了|下来|起来|下去|回去|掉了|灭了|亮了|开了|上了|住了)|(?:合拢|关上|关紧|关好|打开|敞开|合上|合紧|合严|扣上|扣紧|扣住|锁上|锁紧|锁住|锁死|反锁|熄灭|点亮|暗下|亮起|停下|停转|停住|停稳|断开|裂开|碎裂|倒下|滑落|掉下|掉落|落下|松开|卡住|卡紧|压实|压平|贴紧|封住|封严|盖严|盖好|盖上|归位|复位)(?:了|下来|起来|下去|原位|原处|到位)|(?:反锁|归位|复位|停转|熄灭|碎裂|合拢)|(?:落回|滑回|退回|缩回|弹回|放回|移回)(?:原位|原处|到位)了?)$/u;

function isStateResult(clause: string): boolean {
  const match = stateResult.exec(clause);
  if (match === null) return false;
  const subject = match[1]!;
  return !abstractStateSubject.test(subject) && !/(?:有|无|相)关/u.test(clause);
}

// 尚未变化也是现场状态。匹配到这类谓语后，不能再靠“落下 + 来”等宽松动作规则绕过主语复核。
const unchangedStates = [
  [/^(?:落下[来去]?|升起来?|降下[来去]?)$/u, /^(?:[门窗布]帘|帘子|幕布|帷幕|大幕|卷帘门|闸门)$/u],
  [/^(?:开|打开|拉开|关|关上|合上|关紧|合拢)$/u, /^(?:门|大门|房门|车门|舱门|窗|窗户|门窗|[门窗布]帘|帘子|幕布|帷幕|大幕|卷帘门|闸门)$/u],
  [/^(?:亮|亮起|亮起来|灭|熄灭|暗下来)$/u, /^(?:灯|灯光|路灯|台灯|顶灯|指示灯|信号灯)$/u],
  [/^响(?:起|起来)?$/u, /^(?:铃|门铃|警铃|闹钟|钟声|铃声|汽笛)$/u],
] as const;

function unchangedState(plain: string): boolean | undefined {
  const match = /^(\p{L}{1,24}?)(?:还|仍|依然|依旧)?(?:没有?|尚未|未)(\p{L}{1,4})$/u.exec(plain);
  if (!match) return undefined;
  const subject = match[1]!;
  const change = match[2]!;
  for (const [predicate, objects] of unchangedStates) {
    if (predicate.test(change)) return objects.test(subject);
  }
  return undefined;
}

// 句首纯客观时间/地点/路径/场合状语。严禁单独放行，只能在整句前部修饰后接的物理动作分句。
const adverbialGuard = /眼[里中]|心目|印象|想象|预料|意料|计划|安排|控制|掌握|视线外|视野外|死角|背后|密室|暗室|暴露|揭穿|揭露|泄密|背叛|出卖|嫁祸|伪造|造假|谋划|商议|密谋|私语|耳语|低语|睡着|昏迷|晕倒|失神|走神|闹翻|决裂|不会|将会|可能会|一定会|总会|才会|就会|还会|也会|可能|能够|应该|必须/u;
const timeAdverbial = /^(?:清晨|早春|暮春|初夏|仲夏|盛夏|初秋|深秋|秋末|初冬|隆冬|岁末|入夜|入暮|傍晚|黄昏|午后|晌午|正午|子夜|午夜|半夜|凌晨|拂晓|黎明|次日|翌日|当天|当晚|当夜|隔日|隔天|次晨|片刻|不久|随后|旋即|转眼|前夜|昨夜|今晨|今早|今晚|明早|明天|次日(?:清晨|上午|中午|下午|傍晚|晚上|夜里)|第二天(?:一早|清晨|上午|中午|下午|傍晚|晚上|夜里)?|第[一二三四五六七八九十\d]+[天日夜]|[零一二三四五六七八九十两半几\d]{1,3}(?:年|个月|周|天|日|夜|小时|钟头|分钟|刻钟|秒|更))(?:前|后|时|时分|左右|之前|之后|以前|以后)?$/u;
const clockAdverbial = /^[零一二三四五六七八九十两\d]{1,3}[点时更](?:半|整|钟|许|分|时分)?(?:前|后|之前|之后)?$/u;
const naturalBoundaryAdverbial = /^(?:天色?|日|月|雨|雪|风|雾|潮|钟|铃|灯|火|门|窗)(?:刚|才|快|将|已|未|逐渐)?(?:亮|黑|暗|明|落|出|停|歇|起|涨|退|响|灭|开|关)(?:下来|起来|了)?(?:前|后|时|之前|之后)$/u;
const occasionBoundaryAdverbial = /^([\p{L}\p{N}]{2,5})(?:前|后|时|之前|之后|以前|以后|之际|期间|途中)$/u;
const occasionStemForbidden = /[我你他她它咱谁众人没未不无非被让叫使把将是有着过死病伤亡败输赢好坏错对真假妥空满睡醒晕昏哭笑怒急慌惊怕想说问听看]/u;
const spatialAdverbial = /^(?:在|于|从|至)(?:[\p{L}\p{N}·]{0,14}(?:门口|门外|门内|门边|门旁|门前|门后|窗边|窗前|窗外|窗下|桌边|桌前|桌旁|台前|台边|柜前|柜旁|墙边|墙角|墙根|街口|街角|路口|巷口|渡口|码头|站台|月台|广场|走廊|过道|厅里|厅外|厅内|院里|院外|院中|屋里|屋外|室内|室外|楼下|楼上|楼梯口|边缘|尽头|中央|中间|一侧|一旁|旁边|对侧|对面|附近|外面|里面|里头|外头|前头|后头|上头|下头)|[\p{L}\p{N}·]{1,14}[里外内上下前后旁侧角口边头处中间])(?:前|后|时)?$/u;
const spatialForbidden = /[把将被是没不想要问听看让叫]/u;
const pathAdverbial = /^(?:沿着|顺着|沿|顺)[\p{L}\p{N}·]{1,14}(?:走|行|往[\p{L}\p{N}·]{1,8}走)?(?:时|后|前)?$/u;
const motionTimedAdverbial = /^(?![在于从至])([\p{L}\p{N}·]{0,8})(?:经过|路过|穿过|拐过|绕过|跨过|迈过|走过|走到|走近|走进|走出|走回|走上|走下|回到|来到|赶到|退到|退回|移到|踏进|踏出|登上|爬上|下到|进到|离开|离去|散去|靠岸|进站|出站|停靠|驶离|驶进|抵达|到达|开门|关门|进门|出门|上楼|下楼|上车|下车|上船|下船)[\p{L}\p{N}·]{0,12}(?:时|后|前|之前|之后)$/u;
const fromMotionTimedAdverbial = /^([\p{L}\p{N}·]{0,8})从[\p{L}\p{N}·]{1,10}(?:出来|进来|走出|走进|离开|回来|爬上|下来|上去|下去|下车|下船)[\p{L}\p{N}·]{0,6}(?:时|后|前|之前|之后)$/u;
const subjectlessMotionAdverbial = /^(?:经过|路过|穿过|拐过|绕过|跨过|迈过|走过|走到|走近|走进|走出|走回|回到|来到|赶到|退到|退回|踏进|踏出|登上|爬上)[\p{L}\p{N}·]{1,12}$/u;

function leadingAdverbial(clause: string): boolean {
  if (!/^[\p{L}\p{N}· ]{2,22}$/u.test(clause)) return false;
  if (abstractClaim.test(clause) || perception.test(clause) || adverbialGuard.test(clause)) return false;
  if (timeAdverbial.test(clause) || clockAdverbial.test(clause) || naturalBoundaryAdverbial.test(clause)) return true;
  if (pathAdverbial.test(clause) || motionTimedAdverbial.test(clause) || fromMotionTimedAdverbial.test(clause) ||
      subjectlessMotionAdverbial.test(clause)) return true;
  if (spatialAdverbial.test(clause) && !spatialForbidden.test(clause.slice(1))) return true;
  const occasion = occasionBoundaryAdverbial.exec(clause);
  return occasion !== null && !occasionStemForbidden.test(occasion[1]!);
}

function physicalClause(clause: string): boolean {
  // 门牌、招贴等物件上的短题字。只识别完整的揭贴动作，不把引号内的任意话语当成公开对白。
  if (/^[\p{L}·]{1,8}(?:揭下|取下|摘下|挂上|贴上|撕下)[\p{L}\p{N}]{0,18}“[\p{L}\p{N}]{1,10}”$/u.test(clause)) return true;
  if (!/^[\p{L}\p{N}· ]{1,56}$/u.test(clause)) return false;
  if (abstractClaim.test(clause) || subordinateEnd.test(clause) || eventBoundaryEnd.test(clause)) return false;
  // 处置式、物体位置、押送位移、趋近持物或动作结果。
  if (matchesSubjectDisposal(clause)) return true;
  // 含处置介词“把/将”却未通过施事边界校验时，禁止继续滑落到静态位置或通用动词规则绕过检查。
  if (/[把将]/u.test(clause) && !/(?:[一两三四五六七八九十几这那]把|火把|把手|扫把|拖把|车把|门把|将军|将领|将士)/u.test(clause)) return false;
  if (subjectEscort.test(clause)) return true;
  if (approachMotion.test(clause)) return true;
  if (matchesConcreteHolding(subjectHolding, clause)) return true;
  if (subjectPathDeparture.test(clause)) return true;
  if (isStateResult(clause)) return true;
  if (/^.{1,16}[夹挂摆放贴压留装搁竖亮躺站坐停趴靠排堆垂插印系落][着在起下了].{1,24}$/u.test(clause)) return true;
  if (/^.{1,12}(?:抽出|拿出|取出|掏出|接过|拿起|解下|摘下|摸出|翻出|端起|拎起|提起).{1,14}(?:递给|交给|还给|送给|递到|交到|放到|放回|压住|塞进|塞给|塞到|扣在|挂在|摆在|放在).{1,14}$/u.test(clause)) return true;
  if (/^.{1,10}(?:数完|点完|清点|数清|签完|验完|交还|归还|交清|付清|退还|收回|取回|拿回|带回|交出|递出|递回|放下|搁下).{1,16}$/u.test(clause)) return true;
  if (/^.{1,10}(?:往|向|朝)[上下前后左右](?:挪|划|指|点|推|摆|敲|移|退|凑|送)(?:了.{1,5})?$/u.test(clause)) return true;
  // 感官动作、可见的操作、动静变化。
  if (/^.{1,14}(?:听见|听到|看见|看到|瞧见|摸到|闻到|传来|响起|响了|敲响|核对|索要|检查|翻看|翻开|伸手|抬头|低头|回头|收起|收好|放好|放回|摆好|折好|叠好|扣好|锁好|封好|挂好|贴好|盖好|系好|绑好|包好|卷起|拆开|解开|接过|拿起|取出|取下|举起|摊开|推开|拉开|打开|合上|关上|掀开|摇头|点头|敲门|走进|走过|走出|走到|走回|走上|走下|走近|走过来|走过去|走上前|回到|离开|离去|退出|退回|退到|转身|起身|站起|坐下|蹲下|停下|迈过|迈出|迈进|跨过|跨进|跨出|踏进|踏出|穿过|驶过|驶离|靠岸|进站|出站|锁上|反锁|扣上|按住|松开).{1,24}$/u.test(clause)) return true;
  if (/^.{1,12}(?:(?:转身离开|转身离去|转身走了|起身离开|起身走了|停下脚步|放下手|抬起头|低下头|转过身|回过头|站起身|坐下来|蹲下身|把门反锁)|(?:转身|起身|站起|坐下|蹲下|停下|抬头|低头|回头|点头|摇头|伸手|松手|放手|走上前|退回去|退出来|走过来|走过去)了?)$/u.test(clause)) return true;
  const motion = /^(.{1,14})[跺翻拍敲摇推转眨擦抬拉摔喊吹点亮响灭熄停暗关开][了过起下着动灭亮].{0,20}$/u.exec(clause);
  return motion !== null && !abstractStateSubject.test(motion[1]!);
}

const measuredInterval = /^.{1,14}(?:至少|至多)?还[需有要][零一二三四五六七八九十百千万两半\d]+(?:年|个月|天|日|小时|分钟|秒|时辰|刻钟)[才后内].{1,8}$/u;

// 处置式或主动作之后可省略同一施事者的连续动作分句。
const transfer = /^(?:只|又|却|再|随后|顺手|便|就)?(?:拿|取|带|领|收|递|放|交|送|塞|扣|搁|压|推|拉)(?:走|回|去|来|下|还|出|给|起|上|进|紧|住|好)了?[\p{L}\p{N}·]{1,18}$/u;
const coordinated = /^(?:只|又|却|再|随后|顺手|轻轻|慢慢|连忙|赶紧|便|就)?(?:摊开|打开|翻开|合上|合拢|收起|收好|接过|取出|拿出|抽出|掏出|举起|拿起|拿上|提起|拎起|带上|松开|按住|摁住|压住|托住|扶住|握住|攥紧|扣上|扣紧|锁上|反锁|关上|关紧|吹灭|熄灭|点亮|掀开|揭开|拆开|解开|折好|叠好|放下|搁下|递出|交出|归还|交还|退回|擦干|拍掉|掸掉|系紧|绑紧)了?[\p{L}\p{N}·]{1,20}$/u;
const omittedPlacement = /^(?:又|再|随后|顺手|便|就)?(?:扣在|挂在|贴在|放在|搁在|留在|夹在|压在|摆在|塞进|装进|收进|放进|锁进|存入|插进|按在|摁在|推回|放回|递给|交给|还给|送给)[\p{L}\p{N}·]{1,18}$/u;
// 连续多次接取/取放（含又/再/随后 + 单字动作 + 了/过 + 带定语的具体宾语）。
const continuedTakePut = /^(?:又|再|却|只|随后|顺手|便|就)(?:接|拿|取|收|递|放|交|送|塞|扣|搁|抽|拔|摘|解|拆|拎|提|抱|端|捧|夹|压|掀|揭|翻|摊|折|叠|挂|贴|锁|关|开|推|拉)(?:了|过)([\p{L}\p{N}·]{1,22})$/u;
const leaving = /^(?:转身|起身|随后|便|就|然后|慢慢|缓缓|快步|径直|低头|回头)?(?:离开|离去|走了|离开了|走出去|走出门|走开了|离去了|转身离开|转身离去|转身走了|转身出门|起身离开|起身走了|出门去了|退了出去|退回门外|退回原处|走了出去|走了进去|走回了?[\p{L}\p{N}·]{1,10}|走进了?[\p{L}\p{N}·]{1,10}|走出了?[\p{L}\p{N}·]{1,10}|离开了?[\p{L}\p{N}·]{1,10}|回了?[\p{L}\p{N}·]{1,10}|进了?[\p{L}\p{N}·]{1,10}|出了?[\p{L}\p{N}·]{1,10})$/u;
const stationary = /^(?:旁边|一旁|对面|另一侧|桌上|地上|门边|墙边|柜台上)的[\p{L}\p{N}]{1,12}(?:没动|纹丝不动|仍在原处|留在原处)$/u;

function matchesContinuedTakePut(clause: string): boolean {
  const match = continuedTakePut.exec(clause);
  if (match === null) return false;
  const object = match[1]!;
  return !abstractObject.test(object) && !/^(?:心|气|话|手脚|个空|空|风)$/u.test(object);
}

function omittedActionClause(clause: string): boolean {
  if (!/^[\p{L}\p{N}· ]{1,56}$/u.test(clause)) return false;
  if (abstractClaim.test(clause) || subordinateEnd.test(clause) || eventBoundaryEnd.test(clause)) return false;
  return omittedDisposal.test(clause) || omittedEscort.test(clause) || matchesConcreteHolding(omittedHolding, clause) ||
    omittedPathDeparture.test(clause) || transfer.test(clause) || coordinated.test(clause) ||
    omittedPlacement.test(clause) || matchesContinuedTakePut(clause) || leaving.test(clause);
}

function continuationClause(clause: string): boolean {
  if (physicalClause(clause) || omittedActionClause(clause)) return true;
  if (abstractClaim.test(clause)) return false;
  return measuredInterval.test(clause) || stationary.test(clause);
}

function hasLeadingSubject(clause: string): boolean {
  const motion = motionTimedAdverbial.exec(clause) ?? fromMotionTimedAdverbial.exec(clause);
  return motion !== null && motion[1]!.length > 0;
}

export const postedHeading = /^[\p{L}]{0,10}(?:上|口|旁|边|外|前)(?:挂着|贴着|竖着|立着)[\p{L}]{0,10}(?:表|牌|卡|单|告示)[：:]/u;

function postedMeasurements(text: string): boolean {
  if (/隐藏|暗藏|内部|保密|私密|仅供|未公开|不公开|密室|暗室/u.test(text)) return false;
  const rows = text.replace(postedHeading, "").replace(/[。.]$/u, "").split(/[；;]/u);
  return rows.length <= 6 && rows.every((row) =>
    /^[\p{L}\p{N}·]{1,16}[，,][零一二三四五六七八九十百千万两半点\d]{1,10}(?:元|角|钱|两|文|米|公里|里|海里|千米|光年|克|公斤|斤|年|个月|天|日|小时|分钟|秒|时辰|刻钟)$/u.test(row));
}

// 交接现场常把落款、收存写在同一句。各分句都得是能看到的操作，不能只认第一处动作。
function handover(clauses: readonly string[]): boolean {
  const [start, next, last] = clauses;
  if (!start || !next || clauses.length > 3) return false;
  if (clauses.some((part) => abstractClaim.test(part))) return false;
  if (last === undefined && /^[\p{L}·]{1,10}(?:交来|送来|转来|递来|带来|付了|交了)[\p{L}\p{N}]{1,12}$/u.test(start)) {
    return /^说(?:明早|明晚|后天|明天|今天|今晚|下午|上午)?(?:[零一二三四五六七八九十两\d]{1,3}[点时](?:半|钟)?)?(?:来|去)(?:拿|取|换|收|交|送|接|领|还)[\p{L}\p{N}]{1,8}$/u.test(next);
  }
  if (last === undefined && /^[\p{L}·]{1,10}(?:翻开|摊开|打开)[\p{L}\p{N}]{1,12}$/u.test(start)) {
    return /^在[\p{L}\p{N}]{1,12}[栏页格表单册簿][里上]?(?:写上|签下|填入)(?:[他她我]的)?(?:名字|姓名|签名|工号)$/u.test(next);
  }
  if (!/^[\p{L}·]{1,10}(?:收进|塞进|装进|放进|锁进|存入)[\p{L}\p{N}]{1,12}$/u.test(start)) return false;
  if (!/^在[\p{L}\p{N}]{1,12}(?:写|盖|签|画|划)(?:了|上|下)(?:个|一个)?“[\p{L}\p{N}]{1,6}”$/u.test(next)) return false;
  return last === undefined || /^(?:又|再)?[把将][\p{L}\p{N}]{1,14}(?:“[\p{L}\p{N}]{1,8}”)?(?:一起|一块儿?)?(?:夹进|塞进|放进|收入|锁进|装进)[\p{L}\p{N}]{1,12}$/u.test(last);
}

function stripQuotedSpans(text: string): string {
  // 仅剥离成对闭合的引语内容；引号未闭合时退回整句原文，防止截断引语掩盖叙述。
  const closing = new Map([["“", "”"], ["「", "」"], ["『", "』"], ["‘", "’"], ['"', '"']]);
  const stack: string[] = [];
  let result = "";
  let segmentStart = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (stack.length > 0 && ch === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) segmentStart = i + 1;
      continue;
    }
    const end = closing.get(ch);
    if (end !== undefined) {
      if (stack.length === 0) result += text.slice(segmentStart, i);
      stack.push(end);
    }
  }
  if (stack.length > 0) return text;
  result += text.slice(segmentStart);
  return result;
}

function extractPerceptionActor(subject: string): { readonly actor: string; readonly exclusive: boolean } {
  const clauseSubject = subject.slice(Math.max(subject.lastIndexOf("，"), subject.lastIndexOf(",")) + 1).trim();
  const actor = clauseSubject.replace(/^(?:只有|唯有|仅有|唯独|仅)/u, "").replace(/(?:独自|一人|一个人|才)+$/u, "");
  const exclusive = actor !== clauseSubject ||
    /(?:^|[，,])(?:只有|唯有|仅有|唯独|仅)|(?:独自|一人|一个人)(?:$|[，,])/u.test(subject);
  return { actor, exclusive };
}

/** 同一有限视角下，拦截明确归属他人或因别名冲突无法归属本人的排他感知。 */
export function hasForeignExclusivePerception(text: string, viewerNames: readonly string[]): boolean {
  const narration = stripQuotedSpans(text.trim());
  let segmentStart = 0;
  for (const match of narration.matchAll(perceptionGlobal)) {
    const { actor, exclusive } = extractPerceptionActor(narration.slice(segmentStart, match.index));
    if (exclusive && !viewerNames.includes(actor)) return true;
    segmentStart = match.index + match[0].length;
  }
  for (const match of narration.matchAll(exclusiveRecipient)) {
    const recipient = match[1]!;
    if (!viewerNames.includes(recipient)) return true;
  }
  return false;
}

/** 无卡且未限视角的普通正式前文准入：承接跨题材客观陈述，但绝不把裸缺省等价全知。 */
export function isCardlessContinuableStatement(text: string): boolean {
  const sentence = text.trim();
  if (sentence.length === 0) return false;
  if (privateAudio.test(sentence)) return false;
  if (postedHeading.test(sentence)) return postedMeasurements(sentence);
  if (mental.test(sentence) || concealed.test(sentence)) return false;
  const narration = stripQuotedSpans(sentence).trim();
  if (narration.length === 0) return true;
  if (/[？?]/u.test(narration)) return false;
  const narrationForMental = narration.replace(/[：:]/gu, "，").replace(/[，,。！？!?；;\s]+$/u, "");
  if (narrationMental.test(narrationForMental) || narrationConcealed.test(narration) || omniscientClaim.test(narration)) {
    return false;
  }
  const clauses = narrationForMental.split(/[，,；;]/u).map((part) => part.trim()).filter(Boolean);
  if (clauses.some((part) => /可能/u.test(part) && !measuredInterval.test(part))) return false;
  const sense = perception.exec(narration);
  if (sense !== null) {
    const { exclusive } = extractPerceptionActor(narration.slice(0, sense.index));
    if (exclusive || perception.test(narration.slice(sense.index + sense[0].length))) return false;
    return /^.{1,12}听[见到][一二三四五六七八九十几两数0-9]+声[\p{L}]{1,5}[。！？!?.]?$/u.test(narration);
  }
  return true;
}

/** 计划中的可见动作与正式前文分开判断。前文中个人感知只对明确的感知者开放。 */
export function isObservableAction(text: string, viewer?: { readonly names: readonly string[]; readonly limited: boolean }): boolean {
  const sentence = text.trim();
  if (mental.test(sentence) || concealed.test(sentence) || inferredIntent.test(sentence)) return false;
  if (privateAudio.test(sentence)) return false;
  if (postedHeading.test(sentence)) return postedMeasurements(sentence);
  const sense = perception.exec(sentence);
  if (sense !== null) {
    const { actor, exclusive } = extractPerceptionActor(sentence.slice(0, sense.index));
    if (viewer !== undefined) {
      const ambient = !viewer.limited && !exclusive && ambientSound.test(sentence);
      if (!ambient && !viewer.names.includes(actor)) return false;
      if (perception.test(sentence.slice(sense.index + sense[0].length))) return false;
    } else if (exclusive) return false;
  }
  if (/^(?:“[^“”\n]{1,160}”|「[^「」\n]{1,160}」|『[^『』\n]{1,160}』)$/u.test(sentence)) return true;
  // 冒号前须有可见动作。先在整句上排除私念与受限感知，再判断动作，不拆下对白单独授权。
  const speech = sentence.match(/^([^：:“”]+)[：:]“[^“”\n]{1,160}”$/u);
  const plain = speech ? speech[1]! : sentence.replace(/[。！？!?；;.]$/u, "");
  if (narrationMental.test(plain) || narrationConcealed.test(plain)) return false;
  const unchanged = unchangedState(plain);
  if (unchanged !== undefined) return unchanged && !speech && !/[？?]$/u.test(sentence);
  const clauses = plain.split(/[，,]/u).map((part) => part.trim());
  if (clauses.some((part) => part.length === 0)) return false;
  // 仅在物理传播耗时下限分句中保留“才可能抵达”类表述；其余叙述位置的“可能”一律按揣测拦截。
  if (clauses.some((part) => /可能/u.test(part) && !measuredInterval.test(part))) return false;
  if (clauses.length === 1) return physicalClause(clauses[0]!);
  // 保留公共扩音设备、说话人和整段引语，不能把台词拆成已确认的叙述。
  if (speech && clauses.length === 2 && /^(?:喇叭|扩音器|扬声器)[\p{L}]{1,4}一声$/u.test(clauses[0]!) &&
      /^传来[\p{L}·]{1,12}的声音$/u.test(clauses[1]!)) return true;
  const hasLead = clauses.length <= 4 && !physicalClause(clauses[0]!) && leadingAdverbial(clauses[0]!);
  const actionClauses = hasLead ? clauses.slice(1) : clauses;
  if (!speech && handover(actionClauses)) return true;
  if (actionClauses.length === 0 || actionClauses.length > 3) return false;
  const first = actionClauses[0]!;
  const firstOk = physicalClause(first) || (hasLead && hasLeadingSubject(clauses[0]!) && omittedActionClause(first));
  return firstOk && actionClauses.slice(1).every((part) => continuationClause(part));
}
