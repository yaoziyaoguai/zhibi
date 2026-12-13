import { useLayoutEffect, useState } from "react";
import { InkIcon } from "./InkIcon.js";

const storageKey = "zhibi.reading.v1";
const initial = { theme: "night", typeface: "serif", size: "18" };
const options = {
  theme: { night: "松烟", day: "温纸", system: "跟随系统" },
  typeface: { serif: "宋体", sans: "黑体" },
  size: { "16": "16", "18": "18", "20": "20", "22": "22" },
};
const headings = { theme: "外观", typeface: "正文字体", size: "正文字号" };
const fields = ["theme", "typeface", "size"] as const;

function loadReading() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === null) return { value: initial, notice: "" };
    const [theme, typeface, size, ...rest] = saved.split("/");
    if (theme && typeface && size && !rest.length && Object.hasOwn(options.theme, theme) &&
        Object.hasOwn(options.typeface, typeface) && Object.hasOwn(options.size, size)) {
      return { value: { theme, typeface, size }, notice: "" };
    }
    return { value: initial, notice: "外观记录无效，已恢复默认显示。" };
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return { value: initial, notice: "无法读取外观记录，可在本窗口调整。" };
  }
}

export function ReadingSettings() {
  const [{ value, notice }, setReading] = useState(loadReading);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.changingPaper = "true";
    for (const field of fields) document.documentElement.dataset[field] = value[field];
    const frame = requestAnimationFrame(() => { delete root.dataset.changingPaper; });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  function apply(next: typeof initial) {
    try {
      localStorage.setItem(storageKey, fields.map((field) => next[field]).join("/"));
      setReading({ value: next, notice: "" });
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      setReading({ value: next, notice: "无法保存外观，本次调整仅对当前窗口生效。" });
    }
  }
  return <>
    <button type="button" popoverTarget="reading-settings" className="btn btn-ghost reading-toggle"
      data-testid="reading-toggle" title="调整日夜外观、正文字体与字号"><InkIcon name="type" />排版</button>
    <section popover="auto" id="reading-settings" aria-label="外观与排版">
      <header><h2>外观与排版</h2>
        <button className="btn btn-ghost" type="button" aria-label="关闭排版设置" popoverTarget="reading-settings"
          popoverTargetAction="hide"><InkIcon name="close" /></button>
      </header>
      {fields.map((field) => <fieldset key={field}>
        <legend>{headings[field]}</legend>
        <div>{Object.entries(options[field]).map(([id, label]) =>
          <button type="button" key={id} aria-pressed={value[field] === id} data-testid={`reading-${id}`}
            onClick={() => apply({ ...value, [field]: id })}>{label}</button>)}</div>
      </fieldset>)}
      <div className="reading-specimen">天快亮了，窗外落着细雨。</div>
      <footer><span>仅在本机保存</span><button type="button" className="zstudio-link" onClick={() => apply(initial)}>恢复默认</button></footer>
      {notice && <p role="status">{notice}</p>}
    </section>
  </>;
}
