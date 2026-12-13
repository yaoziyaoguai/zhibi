import dgram from "node:dgram";
import net from "node:net";

// 只准许正向对照专用的回环端口，且只记录目的地，不记录头部、凭据或请求正文。
export function installNodeNetworkProbe(record, controlUrl) {
  const control = controlUrl === undefined ? null : new URL(controlUrl);
  if (control !== null && (control.protocol !== "http:" || control.hostname !== "127.0.0.1")) {
    throw new Error("M1.2 网络正向对照必须是本地 HTTP 回环");
  }
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = typeof first === "object" ? first : { port: first, host: args[1] };
    const host = typeof options.host === "string" ? options.host : null;
    const port = typeof options.port === "number" || typeof options.port === "string"
      ? String(options.port) : null;
    const permitted = control !== null && host === control.hostname && port === control.port;
    record({ kind: "m12_network", layer: "node-socket", host, port, permitted });
    if (!permitted) throw new Error("隔离验收拦截了非对照 Node socket 连接");
    return Reflect.apply(connect, this, args);
  };
  for (const method of ["connect", "send"]) {
    dgram.Socket.prototype[method] = function () {
      record({ kind: "m12_network", layer: `node-dgram.${method}`, permitted: false });
      throw new Error("隔离验收不允许 UDP 请求");
    };
  }
  record({ kind: "m12_network_probe_ready", control: control !== null, layers: ["node-socket", "node-dgram"] });
}

export async function runNetworkControl(fetcher, url, layer, record) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(4000) });
  const body = await response.text();
  if (!response.ok || body !== "loopback-only") throw new Error(`M1.2 ${layer} 网络对照响应错误`);
  record({ kind: "m12_network_control_received", layer, status: response.status });
}
