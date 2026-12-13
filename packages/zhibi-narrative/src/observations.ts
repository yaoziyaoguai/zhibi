// 只把可辨认的外部动作、声响、位置等句式列为现场候选。未能判断的句子由作者单独标明，
// 不凭完整句、命中检索或同一 POV 获准。这一步不替代来源、锁定范围和时点的复核。
const mental = /心[里中底头想知声算]|脑[中海]|念头|内心|默[念想]|暗[想忖自]|记[得起忆]|回[忆想]|想[起到着]|梦[见中里]|以为|知道|明白|认[定出为]|意识到|打算|决定|猜[测想]|推[断测]|怀疑|料到|盘算|琢磨|仿佛|假如|如果|也许/u;
const concealed = /暗[中地]|私下|偷偷|悄悄|背着|独自|无人|没人|不为人知|瞒着|原来|其实|真正|真相|秘密|幕后|隐瞒|故意|注定|因为|为了|意味着|证明|就是|竟是|才是/u;

function physicalClause(clause: string): boolean {
  // 门牌、招贴等物件上的短题字。只识别完整的揭贴动作，不把引号内的任意话语当成公开对白。
  if (/^[\p{L}·]{1,8}(?:揭下|取下|摘下|挂上|贴上|撕下)[\p{L}\p{N}]{0,18}“[\p{L}\p{N}]{1,10}”$/u.test(clause)) return true;
  if (!/^[\p{L}\p{N}· ]{1,56}$/u.test(clause)) return false;
  // 处置式、物体位置或动作结果。
  if (/^.{1,14}[把将].{1,18}[交递送放留扣搁挂摆装收封塞推插压贴藏移挪折叠翻摊扔拧搬系绑摔披铺抛转][给到在进上下了开回起出向好过断紧成].{0,22}$/u.test(clause)) return true;
  if (/^.{1,16}[夹挂摆放贴压留装搁竖亮躺站坐停趴靠排堆垂插印系落][着在起下了].{1,24}$/u.test(clause)) return true;
  if (/^.{1,12}(?:抽出|拿出|取出|掏出|接过|拿起|解下|摘下).{1,14}(?:递给|交给|还给|送给|递到|交到|放到).{1,12}$/u.test(clause)) return true;
  if (/^.{1,10}(?:数完|点完|清点|数清|签完|验完|交还|归还|交清|付清|退还).{1,16}$/u.test(clause)) return true;
  if (/^.{1,10}(?:往|向)[上下前后左右](?:挪|划|指|点|推|摆|敲)(?:了.{1,5})?$/u.test(clause)) return true;
  // 感官动作、可见的操作、动静变化。
  if (/^.{1,14}(?:听见|听到|看见|看到|瞧见|摸到|闻到|传来|响起|响了|敲响|核对|索要|检查|翻看|翻开|伸手|抬头|低头|回头|收起|拆开|接过|拿起|取出|取下|举起|摊开|推开|拉开|打开|合上|关上|掀开|摇头|点头|敲门|走进|走过|驶过|驶离).{1,24}$/u.test(clause)) return true;
  return /^.{1,14}[跺翻拍敲摇推转眨擦抬拉摔喊吹点亮响灭熄停暗关开][了过起下着动灭亮].{0,20}$/u.test(clause);
}

const measuredInterval = /^.{1,14}(?:至少|至多)?还[需有要][零一二三四五六七八九十百千万两半\d]+(?:年|个月|天|日|小时|分钟|秒|时辰|刻钟)[才后内].{1,8}$/u;

const perception = /听见|听到|看见|看到|瞧见|摸到|闻到/u;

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

/** 计划中的可见动作与正式前文分开判断。前文中个人感知只对明确的感知者开放。 */
export function isObservableAction(text: string, viewer?: { readonly names: readonly string[]; readonly limited: boolean }): boolean {
  const sentence = text.trim();
  if (mental.test(sentence) || concealed.test(sentence)) return false;
  if (/(?:耳机|耳麦|听筒|耳塞).{0,8}(?:传来|响起|响了)/u.test(sentence)) return false;
  if (postedHeading.test(sentence)) return postedMeasurements(sentence);
  const sense = perception.exec(sentence);
  if (sense !== null) {
    const subject = sentence.slice(0, sense.index);
    const actor = subject.replace(/^(?:只有|唯有|仅有|唯独|仅)/u, "").replace(/(?:独自|一人|一个人|才)$/u, "");
    const exclusive = actor !== subject;
    if (viewer !== undefined) {
      const ambient = !viewer.limited && !exclusive && /^.{1,12}听[见到][一二三四五六七八九十几两数0-9]+声[\p{L}]{1,5}[。！？!?.]?$/u.test(sentence);
      if (!ambient && !viewer.names.includes(actor)) return false;
      if (perception.test(sentence.slice(sense.index + sense[0].length))) return false;
    } else if (exclusive) return false;
  }
  if (/^(?:“[^“”\n]{1,160}”|「[^「」\n]{1,160}」|『[^『』\n]{1,160}』)$/u.test(sentence)) return true;
  // 冒号前须有可见动作。先在整句上排除私念与受限感知，再判断动作，不拆下对白单独授权。
  const speech = sentence.match(/^([^：:“”]+)[：:]“[^“”\n]{1,160}”$/u);
  const plain = speech ? speech[1]! : sentence.replace(/[。！？!?；;.]$/u, "");
  const clauses = plain.split(/[，,]/u);
  if (clauses.length === 1) return physicalClause(plain);
  // 保留公共扩音设备、说话人和整段引语，不能把台词拆成已确认的叙述。
  if (speech && clauses.length === 2 && /^(?:喇叭|扩音器|扬声器)[\p{L}]{1,4}一声$/u.test(clauses[0]!) &&
      /^传来[\p{L}·]{1,12}的声音$/u.test(clauses[1]!)) return true;
  if (!speech && handover(clauses)) return true;
  if (clauses.length > 3) return false;
  // 处置式之后可省略同一施事者，仅放行有明确宾语的取放动作。
  const transfer = /^(?:只|又|却|再|随后)?(?:拿|取|带|领|收|递|放|交|送)(?:走|回|去|来|下|还|出|给|起)了?[\p{L}\p{N}·]{1,16}$/u;
  const coordinated = /^(?:又|再|随后)?(?:摊开|打开|翻开|合上|收起|接过|取出|举起|拿起|拿上|提起|带上|松开|按住)[\p{L}\p{N}·]{1,20}$/u;
  const leaving = /^(?:转身|随后|起身)?(?:走了|离开了|走出去|走出门|走开了|离去了)$/u;
  const stationary = /^(?:旁边|一旁|对面|另一侧)的[\p{L}\p{N}]{1,12}(?:没动|纹丝不动|仍在原处)$/u;
  return physicalClause(clauses[0]!) && clauses.slice(1).every((part) =>
    physicalClause(part) || measuredInterval.test(part) || transfer.test(part) || coordinated.test(part) || leaving.test(part) || stationary.test(part));
}
