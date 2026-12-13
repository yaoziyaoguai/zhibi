import fs from "node:fs";
import path from "node:path";

export const demoQuote = "守门人用袖口擦亮了刻着𠮷字的铜铃。";
export const demoMention = "陆七收起纸伞，沿堤岸走进茶寮。";
export const negativeQuote = "他不肯交出渡口的钥匙。";
export const repeatQuote = "柜门背后没有回音。";
export const contextualRepeat = "窗前的水滴敲了两下。";

function chapter(id: string, order: number, title: string, body: string) {
  return `---\nid: ${id}\norder: ${order}\ntitle: ${title}\n---\n${body}`;
}

function writeOutline(book: string, id: string, title: string, volumes: ReadonlyArray<{ id: string; title: string }>) {
  fs.mkdirSync(book);
  fs.writeFileSync(path.join(book, "outline.yaml"), [
    "format: zhibi-book", "formatVersion: 1", `id: ${id}`, `title: ${title}`, "volumes:",
    ...volumes.map((volume) => `  - {id: ${volume.id}, title: ${volume.title}}`), "foreshadows: []", "",
  ].join("\n"), { flag: "wx" });
  fs.writeFileSync(path.join(book, ".gitignore"), ".zhibi/cache/\n", { flag: "wx" });
  fs.mkdirSync(path.join(book, "manuscript"));
  for (const volume of volumes) fs.mkdirSync(path.join(book, "manuscript", volume.id));
  fs.mkdirSync(path.join(book, "codex"));
  fs.writeFileSync(path.join(book, "codex", "e_luchen.yaml"), "id: e_luchen\nkind: character\nname: 陆沉\naliases: [陆七]\nfacts: []\n", { flag: "wx" });
}

export function writeSmallBook(book: string) {
  writeOutline(book, "book_m13_demo", "渡口旧灯", [{ id: "v_river", title: "江岸" }, { id: "v_pass", title: "关城" }]);
  const teahouse = path.join(book, "manuscript/v_river/茶寮.md");
  const ferry = path.join(book, "manuscript/v_river/夜渡.md");
  const watch = path.join(book, "manuscript/v_pass/守门.md");
  const repeat = `\n${"廊上的风吹过瓦檐。".repeat(8)}\n${repeatQuote}\n${"账簿仍摊在旧桌上。".repeat(8)}\n`;
  const teahouseBody = [
    "陆沉在茶寮递过一张旧船票。", "柜台旁一股湿木头的气味。", negativeQuote,
    `旧屋的窗纸快破了。${contextualRepeat}院内没有点灯。`,
    `西厢房窗台下放了陶盆。${contextualRepeat}木盆边搁着一截麻绳。`,
    repeat, "店家抬起头，又一次走进后院。", repeat,
  ].join("\n") + "\n";
  const ferryBody = `江水顶着船板，渡工解开了绳索。\n${demoMention}\n`;
  const watchBody = `史书记下大陆沉没的年份。\n巷里有人喊了一声。${demoQuote}城门仍未打开。\n门楼上有人挥了挥旗。\n陆沉走进关城，换了一匹马。\n`;
  fs.writeFileSync(teahouse, chapter("ch_teahouse", 100, "茶寮", teahouseBody), { flag: "wx" });
  fs.writeFileSync(ferry, chapter("ch_ferry", 200, "夜渡", ferryBody), { flag: "wx" });
  fs.writeFileSync(watch, "﻿" + chapter("ch_watch", 100, "守门", watchBody).replaceAll("\n", "\r\n"), { flag: "wx" });
  return { book, teahouse, ferry, watch, teahouseBody, ferryBody, watchBody };
}

export const longQueries = [
  "桥面的积雪遮住了旧车辙。", "账房把灯芯挑高一寸。", "井边的铜瓢里结了一层透明的冰。",
  "北窗外有两声短促的鸟鸣。", "铜扣上留着一圈绿锈。", "末班渔船才从芦湾驶出。",
  "西墙边的盐袋慢慢洇出水痕。", "山道上的石碑刻着𠮷字。", "檐下的竹笼在风里转了半圈。",
  "马房门口多出一双草鞋。", "码头边有人要了一碗姜汤。", "账册后夹着一张去年冬天的船票。",
] as const;

export function writeLongBook(book: string) {
  const volumes = Array.from({ length: 10 }, (_, i) => ({ id: `v_${i + 1}`, title: `第 ${i + 1} 卷` }));
  writeOutline(book, "book_m13_long", "十卷渡口纪事", volumes);
  const places = ["坡脚的石桥", "镇外的旧祠堂", "染坊后门", "船坞旁的沙地", "山口茶棚", "盐市背街", "滩边浅水", "错落的瓦屋", "值夜的哨楼", "开满野花的果园", "窄窄的松林小径"];
  const weather = ["细雨压低了芦叶", "斜阳从窗格里漏进来", "潮气贴在墙上", "雪落得比昨夜更轻", "风把井沿的绳结吹松了", "远处飘来烧栗子的香气", "老榆树下面满是湿叶", "清晨的石阶有一层白霜", "碎冰在江面相撞"];
  const actors = ["渡工", "药铺的伙计", "守城人", "赶早集的婆婆", "石匠", "驿站的账房", "新来的桨手", "陆沉", "修伞匠", "小书生", "押车人", "收盐税的吏员", "捕鱼人"];
  const tasks = ["把桌上的两盏灯按顺序点亮", "弯腰拆开裹紧的布包", "用很轻的声音念出门牌", "把台阶上的断枝收在一处", "端来一盆清水洗净染布的木板", "问了留下钥匙的人去向何处", "等巷口的雨帘停歇", "把上一夜的口信再读了一遍", "接住从木梯上掉下来的空罐", "记下船舱里每一只箱子的号码", "循着从北门传来的铁铃声过去"];
  let editable = "";
  let editableBody = "";
  let codePoints = 0;
  for (let i = 0; i < 1500; i += 1) {
    const volume = volumes[Math.floor(i / 150)]!;
    const id = `ch_long_${String(i + 1).padStart(4, "0")}`;
    const file = path.join(book, "manuscript", volume.id, `${id}.md`);
    let body = `今日过了${places[i % places.length]}，码头便传来换班的铃声。\n`;
    for (const [j, query] of longQueries.entries()) {
      if (i % (j * j + 3) === j) body += `${query}\n`;
    }
    let scene = 0;
    while (body.length < (i === 0 ? 160 : 2000)) {
      const where = places[(i * 3 + scene * scene) % places.length];
      const climate = weather[(i + scene * 5) % weather.length];
      const who = actors[(i * 7 + scene * 2) % actors.length];
      const action = tasks[(i * 11 + scene * 7) % tasks.length];
      body += `${where}边上，${climate}。${who}${action}，路过的行人这才看清被风吹倒的指路木牌。远处有人唤他回去，山脚的钟声又慢了一拍。\n`;
      scene += 1;
    }
    codePoints += Array.from(body).length;
    fs.writeFileSync(file, chapter(id, (i % 150 + 1) * 100, `江岸纪事 ${i + 1}`, body), { flag: "wx" });
    if (i === 0) {
      editable = file;
      editableBody = body;
    }
  }
  return { book, editable, editableBody, chapters: 1500, codePoints };
}
