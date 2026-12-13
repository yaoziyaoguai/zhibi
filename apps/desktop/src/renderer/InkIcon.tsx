const strokes = {
  quill: "M3 21 13 11M4 20l2-9 8-6 6 6-6 8-10 1ZM14 5l3-3 5 5-3 3M14 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0",
  up: "M6 15l6-6 6 6",
  type: "M2 19 8 4l6 15M4 14h8m10-3v8m0-4a3.5 4 0 1 1-7 0 3.5 4 0 1 1 7 0",
  swap: "M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4",
  select: "M4 5h4m-4 0v4m16-4h-4m4 0v4M4 19h4m-4 0v-4m16 4h-4m4 0v-4M8 12h8",
  book: "M12 6C9 4 5 3.8 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1.2-7-1-10 1Zm0 0v14",
  shelf: "M4 4v16m4-16v16m4-14v14m3-15 5 14",
  folder: "M3 17V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2m-18 7 2.5-7H22l-2.5 7a2 2 0 0 1-2 1.5H5A2 2 0 0 1 3 18Z",
  add: "M5 12h14M12 5v14",
  right: "M4 12h15m-6-6 6 6-6 6",
  back: "M20 12H5m6-6-6 6 6 6",
  refresh: "M20 11a8 8 0 1 0-2 6M20 5v6h-6",
  grid: "M3 4h18v16H3zM3 10h18M10 4v16",
  chat: "M20.5 14a3 3 0 0 1-3 3h-8L4 21V7a3 3 0 0 1 3-3h10.5a3 3 0 0 1 3 3zM8 9h8m-8 4h5",
  edit: "m5 15 11-11a2.8 2.8 0 0 1 4 4L9 19l-5 1 1-5Zm9-9 4 4",
  history: "M3 11a9 9 0 1 1 2 7m-2-13v6h6m3-4v5l3 2",
  tune: "M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zm6 10h4v4h-4z",
  compare: "M3 4h18v16H3zM12 4v16M6 9h3m-3 4h3m6-4h3m-3 4h3",
  close: "m6 6 12 12M18 6 6 18",
  down: "m6 9 6 6 6-6",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0Zm-2 4.7 5.5 5.3",
  check: "m4 12 5 5L20 6",
  focus: "M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6",
  restore: "M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5",
  pin: "M6 4h12v17l-6-4-6 4z",
  send: "M12 20V4m-7 7 7-7 7 7",
  stop: "M6 6h12v12H6z",
};

export function InkIcon({ name, size = 16 }: { name: keyof typeof strokes; size?: number }) {
  return <svg className="ink-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={strokes[name]} />
  </svg>;
}

export function Brand() {
  return <span className="brand-mark">
    <svg width="26" height="26" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      <path d="M3 28 6 13l11-6 8 8-6 11-13 3 8-8a3 3 0 1 0-2.5-2.5Z" />
      <path d="M19 5 24 0l8 8-5 5Z" opacity=".72" />
    </svg>
    执笔 <small>ZHIBI</small>
  </span>;
}
